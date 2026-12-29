// Notifications for the app installed from a build (not the Home Screen web version, see push.web.ts).
import * as Device from 'expo-device'; import * as Notifications from 'expo-notifications'; import Constants, { ExecutionEnvironment } from 'expo-constants'; import { Platform } from 'react-native'; import type { Client } from './api';
export type PushState = 'on' | 'off' | 'blocked' | 'install' | 'unsupported';
Notifications.setNotificationHandler({ handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }) });
/** Expo Go cannot receive notifications, so there it counts as having no project. */
const project = () => Constants.executionEnvironment === ExecutionEnvironment.StoreClient ? undefined : Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
export async function pushState(): Promise<PushState> { if (!Device.isDevice || !project()) return 'unsupported'; const p = await Notifications.getPermissionsAsync(); return p.granted ? 'on' : p.canAskAgain ? 'off' : 'blocked'; }
export async function turnOn(api: Client): Promise<PushState> {
  if (!Device.isDevice || !project()) return 'unsupported'; if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync('default', { name: 'Signals', importance: Notifications.AndroidImportance.HIGH });
  const p = await Notifications.requestPermissionsAsync(); if (!p.granted) return p.canAskAgain ? 'off' : 'blocked'; const { data } = await Notifications.getExpoPushTokenAsync({ projectId: project()! }); await api.raw('pushAdd', { expo: data, label: Device.deviceName || Device.modelName || 'Phone' }); return 'on';
}
export async function turnOff(_api: Client) { /* the server forgets the phone when it is removed from the list */ }
export function onOpen(f: (key: string | null) => void) { const open = (r: Notifications.NotificationResponse | null) => { if (r) f((r.notification.request.content.data?.key as string) || null); }; open(Notifications.getLastNotificationResponse()); const s = Notifications.addNotificationResponseReceivedListener(open); return () => s.remove(); }
