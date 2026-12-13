import type { Platform } from './setup';

/** Where a node platform's package takes the settings, for the setup page (before the service reports its platform). */
export const PLATFORM_SETTINGS_PLACE: Record<Platform, string> = {
  umbrel: "the app's settings in umbrelOS",
  startos: 'deadhop payments, Actions, Configure',
};
