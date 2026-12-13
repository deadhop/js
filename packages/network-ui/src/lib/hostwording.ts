import { parseProxy } from './proxy';

/**
 * The node platform whose package runs a service (umbrelOS, StartOS), as the
 * service reports it. Only what the proxy views need.
 */
export type PlatformInfo = {
  /** As in "umbrelOS". */
  name: string;
  /** Where operators change the package's settings. */
  settings_place: string;
  /** The platform's Tor SOCKS proxy, when it has one. */
  tor_proxy: string | null;
  /** Relays through Tor is on: the proxies are the platform's Tor, locked there. */
  use_tor: boolean;
};

/** How the proxy views speak of where locked settings change, and the proxy a new entry starts as. */
export type HostWording = {
  /** Said in the Proxies card when the settings are locked. */
  proxiesLocked: string;
  /** Said in the Rules view when the settings are locked. */
  rulesLocked: string;
  /** How to lock them, after "A key that can change these settings can learn this service's IP address: ". */
  howToLock: string;
  /** The setting that locks them on this host, shown in monospace inside howToLock, or '' when there is none. */
  lockSetting: string;
  /** The proxy a new entry starts as. */
  newProxy: { host: string; port: string };
};

/** A host's own environment: DEADHOP_PROXY_LOCKED, and Tor on this machine. */
export const HOST_WORDING: HostWording = {
  proxiesLocked: 'Locked on the host (DEADHOP_PROXY_LOCKED). These settings can only be changed there.',
  rulesLocked: 'Locked on the host (DEADHOP_PROXY_LOCKED). Rules can only be changed there.',
  howToLock: 'set DEADHOP_PROXY_LOCKED=true on the host to make them host-only.',
  lockSetting: 'DEADHOP_PROXY_LOCKED=true',
  newProxy: { host: '127.0.0.1', port: '9050' },
};

/** The wording for a service on a node platform, or a host's own when there is none. */
export function hostWording(platform: PlatformInfo | null | undefined): HostWording {
  if (!platform) return HOST_WORDING;
  const tor = platform.tor_proxy ? parseProxy(platform.tor_proxy) : null;
  const off = `turn off Relays through Tor in ${platform.settings_place}`;
  const through = platform.tor_proxy ? `Every relay goes through ${platform.name}'s Tor at ${platform.tor_proxy}. ` : '';
  return {
    proxiesLocked: `Relays through Tor is on. ${through}To change the proxies here, ${off}.`,
    rulesLocked: `Relays through Tor is on. To change the rules here, ${off}.`,
    howToLock: `turn on Relays through Tor in ${platform.settings_place} to use ${platform.name}'s Tor and lock them.`,
    lockSetting: '',
    newProxy: tor && tor.host !== '' ? { host: tor.host, port: tor.port } : HOST_WORDING.newProxy,
  };
}
