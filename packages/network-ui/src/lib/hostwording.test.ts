import { describe, expect, it } from 'vitest';
import { HOST_WORDING, hostWording } from './hostwording';

describe('hostWording', () => {
  it('speaks of the host and Tor on this machine when no platform runs the service', () => {
    expect(hostWording(null)).toBe(HOST_WORDING);
    expect(hostWording(undefined).newProxy).toEqual({ host: '127.0.0.1', port: '9050' });
  });

  it("names the platform's settings and starts new proxies at its Tor", () => {
    const w = hostWording({
      name: 'umbrelOS',
      settings_place: "the app's settings in umbrelOS",
      tor_proxy: 'socks5://10.21.21.11:9050',
      use_tor: true,
    });
    expect(w.proxiesLocked).toBe(
      "Relays through Tor is on. Every relay goes through umbrelOS's Tor at socks5://10.21.21.11:9050. To change the proxies here, turn off Relays through Tor in the app's settings in umbrelOS.",
    );
    expect(w.rulesLocked).toContain('To change the rules here, turn off Relays through Tor');
    expect(w.howToLock).toBe("turn on Relays through Tor in the app's settings in umbrelOS to use umbrelOS's Tor and lock them.");
    expect(w.lockSetting).toBe('');
    expect(w.newProxy).toEqual({ host: '10.21.21.11', port: '9050' });
  });

  it('keeps the usual starting proxy on a platform without Tor', () => {
    const w = hostWording({ name: 'StartOS', settings_place: 'deadhop payments, Actions, Configure', tor_proxy: null, use_tor: false });
    expect(w.newProxy).toEqual(HOST_WORDING.newProxy);
    expect(w.proxiesLocked).toBe('Relays through Tor is on. To change the proxies here, turn off Relays through Tor in deadhop payments, Actions, Configure.');
    expect(hostWording({ name: 'X', settings_place: 'Y', tor_proxy: 'not a url', use_tor: false }).newProxy).toEqual(HOST_WORDING.newProxy);
  });
});
