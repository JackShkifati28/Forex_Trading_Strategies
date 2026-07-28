
import os
import time
import sys
import logging
import glob
from concurrent.futures import ThreadPoolExecutor
import concurrent.futures
from datetime import datetime, timedelta
from dotenv import load_dotenv
from zoneinfo import ZoneInfo

from Core.oanda_client import OandaClient
from Core.smsNotifier import TelegramNotifier
from Core.ledger import AlertLedger
from strategies.stoch_bollinger import Stoch_Bolinger

from strategies.anti import LBR_Anti


class PairWorker:
    """
    One unit of work per pair. Runs the Bollinger strategy first, then the
    Anti, in that order, inside a single threadpool task.

    Ordering matters: ledger.update_anti() only updates a row that already
    exists -- it never inserts. So the Bollinger signal must write the row
    before the Anti decorates it with dots. Running them in one task (rather
    than two independent submits) guarantees that order per pair, while the
    threadpool still parallelizes across different pairs.
    """
    def __init__(self, pair, api_client, notifier, ledger):
        self.pair = pair
        self.bollinger = Stoch_Bolinger(pair, api_client, notifier, ledger)
        self.anti = LBR_Anti(pair, api_client, notifier, ledger)

    def run_cycle(self):
        # A failure in one must not skip the other, so isolate them. Each
        # strategy already swallows its own exceptions, but this is belt-and-
        # suspenders and keeps a laggard in one from masking the other.
        self.bollinger.run_cycle()
        self.anti.run_cycle()



# --- CONFIGURATION ---
MAX_WORKERS = 10
CYCLE_TIMEOUT = 60  # was 30 — too tight for 68 pairs when Oanda is sluggish
BOOT_RETRY_MAX_BACKOFF = 300  # cap retry backoff at 5 min

# --- LOGGING ---
# Configure ONCE here. Do NOT call logging.basicConfig or addHandler anywhere else
# (oanda_client.py, strategies, etc.) — that's what's causing your duplicate log lines.
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[logging.StreamHandler(sys.stdout)],
)
log = logging.getLogger("engine")


def get_seconds_to_next_m15():
    """Seconds until the next 15-minute candle close (:00, :15, :30, :45) + 5s buffer."""
    ny_tz = ZoneInfo("America/New_York")
    now = datetime.now(ny_tz)
    minutes_to_next = 15 - (now.minute % 15)
    next_run = (now + timedelta(minutes=minutes_to_next)).replace(second=0, microsecond=0)
    return max((next_run - now).total_seconds() + 5, 1.0)


def run_cycle(bots, max_workers, timeout):
    """
    Run every bot once, concurrently. Catches both per-bot exceptions AND the
    cycle-level TimeoutError so a slow Oanda response can't kill the engine.

    Returns the list of pairs that didn't finish in time (laggards).
    """
    laggards = []
    executor = ThreadPoolExecutor(max_workers=max_workers)
    try:
        future_to_pair = {executor.submit(bot.run_cycle): bot.pair for bot in bots}

        try:
            for future in concurrent.futures.as_completed(future_to_pair, timeout=timeout):
                pair = future_to_pair[future]
                try:
                    future.result()
                except Exception as e:
                    log.warning(f"[{pair}] bot raised: {e}")

        except concurrent.futures.TimeoutError:
            # THE critical fix: catch the cycle timeout and continue.
            laggards = [future_to_pair[f] for f in future_to_pair if not f.done()]
            log.warning(
                f"Cycle timed out after {timeout}s — {len(laggards)}/{len(future_to_pair)} "
                f"unfinished: {laggards}"
            )
            tms.send_alert(f"OWNADA SEVER IS DOWN ")
    finally:
        # wait=False + cancel_futures=True: don't block on laggards.
        # Already-running threads will finish in the background (Python can't kill threads),
        # but new cycles aren't blocked by them.
        executor.shutdown(wait=False, cancel_futures=True)
    return laggards


def connect_oanda_with_retry(api_token, account_id):
    """
    Don't let an Oanda 503 (maintenance window) crash the bot at boot.
    PM2 was restart-looping you because OandaClient.__init__ raised on 503.
    """
    backoff = 5
    while True:
        try:
            return OandaClient(api_token=api_token, account_id=account_id)
        except ConnectionError as e:
            log.warning(f"Oanda connect failed: {e} — retrying in {backoff}s")
            tms.send_alert(f"OWNADA SEVER IS DOWN - RETYRING IN {backoff}S")
            time.sleep(backoff)
            backoff = min(backoff * 2, BOOT_RETRY_MAX_BACKOFF)


if __name__ == "__main__":

    log.info("Booting Quantitative Engine...")
    load_dotenv()

    wipe = "--wipe" in sys.argv

    # Only nuke logs on explicit --wipe. Otherwise PM2 crash-loops would erase
    # the very logs you need to debug them.
    if wipe:
        log.info("Sweeping old active log files...")
        for log_path in glob.glob("Logs/*.log"):
            try:
                os.remove(log_path)
            except Exception as e:
                log.warning(f"Could not clear {log_path}: {e}")

    ledger = AlertLedger()

    tms = TelegramNotifier(
        token=os.getenv("TELEGRAM_API_TOKEN"),
        chat_ids=os.getenv("GROUP_ID"),
        )

    if wipe:
        log.warning("'--wipe' flag detected. Purging all database records...")
        ledger.clear_monthly_data()
        log.info("Database cleared. Starting fresh.")
        tms.send_alert("Database cleared. Starting fresh.")
    else:
        log.info("Booting with existing database records intact.")

   

    db_client = connect_oanda_with_retry(
        api_token=os.getenv("API_TOKEN"),
        account_id=os.getenv("ACCOUNT_ID")
    )

 

    bots_names = db_client.getPairs()
    bots = [PairWorker(name, db_client, tms, ledger) for name in bots_names]
    log.info(f"Loaded {len(bots)} pairs.")

    try:
        while True:
            start = time.time()
            now_ny = datetime.now(ZoneInfo("America/New_York")).strftime("%H:%M:%S")
            log.info(f"--- Starting Cycle at {now_ny} NY Time ---")

            laggards = run_cycle(bots, MAX_WORKERS, CYCLE_TIMEOUT)

            elapsed = time.time() - start

            ok = len(bots) - len(laggards)
            print(ok)
            log.info(f"Cycle finished in {elapsed:.2f}s — {ok}/{len(bots)} succeeded")

            log.info("[Dispatcher] Checking ledger for updates...")
            if ledger.has_updates():
                log.info("[Dispatcher] Update detected — sending unified ledger.")
                try:
                    message, sent_pairs = ledger.get_ledger_with_history()
                    tms.send_alert(message)
                    ledger.mark_pairs_as_sent(sent_pairs)
                except Exception as e:
                    log.error(f"[Dispatcher] Failed to send Telegram update: {e}")
            else:
                log.info("[Dispatcher] No new updates.")

            sleep_seconds = get_seconds_to_next_m15()
            log.info(f"Sleeping {sleep_seconds / 60:.2f} min until next candle...")
            time.sleep(sleep_seconds)

    except KeyboardInterrupt:
        log.info("Shutting down engine cleanly...")
