#if DEBUG
import Foundation

/// A development check on a real phone, against Tests/TestPeripheral.swift running on a Mac nearby:
/// launched with `-OPSelfTest YES`, the page (the site's own src/client/native code) scans through
/// the app, connects to "OpenPack Test", takes heart-rate notifications, reads the trainer's
/// features, sends a control command and gets its answer, then lets go. Each step is printed (see
/// README: devicectl --console); the last line is PASS or FAIL.
///
/// `-OPProbe share|signin|link` instead opens one of the app's sheets from the page (the share
/// sheet with a small file, Google sign-in, an outside link), to look at in the Simulator.
enum SelfTest {
    static var script: String? {
        if let probe = UserDefaults.standard.string(forKey: "OPProbe") {
            return """
            (async () => {
              const app = window.webkit.messageHandlers.openpack, log = m => app.postMessage({ op: 'log', message: 'probe ' + m });
              for (let t = 0; t < 10000 && !window.__openpackNative; t += 100) await new Promise(r => setTimeout(r, 100));
              const probe = \(String(reflecting: probe));
              if (probe === 'share') log(JSON.stringify(await app.postMessage({ op: 'save', name: '../openpack probe ride.fit', type: 'application/vnd.ant.fit', data: btoa('openpack probe') })));
              if (probe === 'signin') log(JSON.stringify(await app.postMessage({ op: 'googleSignIn', url: location.origin + '/api/v1/auth/google/start' })));
              if (probe === 'account') {
                // The game's own button, start to finish: the sheet, the code, the page redeeming it.
                if (location.pathname !== '/profile/account') { location.assign('/profile/account'); return; }
                for (let t = 0; t < 15000 && !document.querySelector('.account-google'); t += 100) await new Promise(r => setTimeout(r, 100));
                document.querySelector('.account-google').click();
                let user = null;
                for (let t = 0; t < 20000 && !user; t += 500) { await new Promise(r => setTimeout(r, 500)); user = (await (await fetch('/api/v1/session')).json()).user; }
                log(user ? 'signed in as ' + user.email : 'not signed in: ' + (document.querySelector('.setup-error, .account-error')?.textContent ?? '?'));
              }
              if (probe === 'link') { log('leaving for openstreetmap.org'); location.assign('https://www.openstreetmap.org/copyright'); }
              if (probe === 'foreign') log(JSON.stringify(await app.postMessage({ op: 'nope' })));
            })();
            """
        }
        guard UserDefaults.standard.bool(forKey: "OPSelfTest") else { return nil }
        return #"""
        (async () => {
          const app = window.webkit.messageHandlers.openpack, log = m => app.postMessage({ op: 'log', message: 'selftest ' + m });
          const wait = ms => new Promise(r => setTimeout(r, ms)), until = async (ok, ms) => { for (let t = 0; t < ms && !ok(); t += 100) await wait(100); return ok(); };
          try {
            await until(() => !!window.__openpackNative, 10000);
            log(`page: bridge ${!!window.__openpackNative}, bluetooth ${typeof navigator.bluetooth?.getDevices}, wake lock ${typeof navigator.wakeLock?.request}, app ua ${/OpenPackApp/.test(navigator.userAgent)}`);
            const heard = new Map(), page = window.__openpackNative;
            window.__openpackNative = e => { if (e.type === 'advert') heard.set(e.id, e); if (e.type === 'bluetooth') log('bluetooth ' + e.state); page(e); };
            const scan = await app.postMessage({ op: 'scan', on: true });
            if (!scan.ok) throw new Error(`scan: ${scan.error.name} ${scan.error.message}`);
            const found = await until(() => [...heard.values()].some(a => a.name === 'OpenPack Test'), 20000);
            await app.postMessage({ op: 'scan', on: false });
            log(`scan: heard ${heard.size} devices`);
            if (!found) throw new Error('OpenPack Test not heard: run companion/ios/Tests/peripheral.sh on the Mac');
            const ad = [...heard.values()].find(a => a.name === 'OpenPack Test');
            log(`advert: rssi ${ad.rssi}, services ${ad.services.map(s => s.slice(4, 8)).join(' ')}`);
            window.__openpackNative = page;
            localStorage.setItem('op:app-bluetooth', JSON.stringify([{ id: ad.id, name: ad.name }]));
            const device = (await navigator.bluetooth.getDevices()).find(d => d.id === ad.id);
            await device.gatt.connect();
            log('connected');
            const hr = await (await device.gatt.getPrimaryService(0x180d)).getCharacteristic(0x2a37), beats = [];
            hr.addEventListener('characteristicvaluechanged', e => beats.push(e.target.value.getUint8(1)));
            await hr.startNotifications();
            await until(() => beats.length >= 3, 8000);
            log(`heart rate: ${beats.join(' ')}`);
            const ftms = await device.gatt.getPrimaryService(0x1826);
            const feature = await (await ftms.getCharacteristic(0x2acc)).readValue();
            log(`trainer features: ${feature.byteLength} bytes, ${feature.getUint32(0, true).toString(16)} ${feature.getUint32(4, true).toString(16)}`);
            const control = await ftms.getCharacteristic(0x2ad9), answers = [];
            control.addEventListener('characteristicvaluechanged', e => answers.push([...new Uint8Array(e.target.value.buffer, e.target.value.byteOffset, e.target.value.byteLength)].join(' ')));
            await control.startNotifications();
            await control.writeValueWithResponse(Uint8Array.of(0x05, 0xc8, 0x00));
            await until(() => answers.length > 0, 5000);
            log(`control: target 200 W, answer ${answers.join(' / ') || 'none'}`);
            let drops = 0;
            device.addEventListener('gattserverdisconnected', () => drops++);
            device.gatt.disconnect();
            const lock = await navigator.wakeLock.request('screen');
            await lock.release();
            log(`let go: ${drops} disconnect event, wake lock taken and released`);
            const pass = beats.length >= 3 && feature.byteLength >= 8 && answers.includes('128 5 1') && drops === 1;
            log(pass ? 'PASS' : 'FAIL');
          } catch (e) { log(`FAIL ${e.name}: ${e.message}`); }
        })();
        """#
    }
}
#endif
