// Builds release/Bot-Studio.apk with only the Android SDK and a JDK: npm run android [-- pc-address.ts.net]
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..'), HERE = path.join(ROOT, 'android');
const first = (...list) => list.find((d) => d && fs.existsSync(d)) ?? (() => { console.error(`Not found: ${list.filter(Boolean).join(', ')}`); process.exit(1); })();
const SDK = first(process.env.ANDROID_HOME, path.join(os.homedir(), 'develop/android-sdk'), path.join(process.env.LOCALAPPDATA ?? '', 'Android/Sdk'));
const JDK = first(process.env.JAVA_HOME, 'C:/Program Files/Android/Android Studio/jbr');
const newest = (d) => path.join(d, fs.readdirSync(d).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1));
const TOOLS = newest(path.join(SDK, 'build-tools')), JAR = path.join(newest(path.join(SDK, 'platforms')), 'android.jar');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-studio-apk-'));
const out = (...p) => path.join(OUT, ...p);
const run = (cmd, ...args) => { const r = spawnSync(cmd, args, { cwd: OUT, encoding: 'utf8', env: { ...process.env, JAVA_HOME: JDK } }); if (r.status !== 0) { console.error(`${path.basename(cmd)} failed\n${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}`); process.exit(1); } return r.stdout; };
const java = (name, ...args) => run(path.join(JDK, 'bin/java.exe'), '-cp', path.join(TOOLS, 'lib', name), ...args);

const address = process.argv[2] ?? '';
if (address && !/^([a-z0-9.-]+\.ts\.net|100(\.\d{1,3}){3})$/.test(address)) { console.error('The address must end in .ts.net, or be the Tailscale number of the PC'); process.exit(1); }
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const code = version.split('.').reduce((n, x) => n * 1000 + Number(x), 0);
fs.cpSync(path.join(HERE, 'res'), out('res'), { recursive: true });
fs.writeFileSync(out('res/values/pc.xml'), `<resources><string name="pc_address" translatable="false">${address}</string></resources>`);

run(path.join(TOOLS, 'aapt2.exe'), 'compile', '--dir', out('res'), '-o', out('res.zip'));
run(path.join(TOOLS, 'aapt2.exe'), 'link', '-I', JAR, '--manifest', path.join(HERE, 'AndroidManifest.xml'), '--java', out('gen'), '--min-sdk-version', '28', '--target-sdk-version', '36', '--version-code', String(code), '--version-name', version, '-o', out('app.apk'), out('res.zip'));
const files = (d) => fs.readdirSync(d, { recursive: true }).map((f) => path.join(d, f)).filter((f) => /\.(java|class)$/.test(f));
fs.mkdirSync(out('classes')); fs.mkdirSync(out('dex'));
run(path.join(JDK, 'bin/javac.exe'), '-encoding', 'UTF-8', '--release', '17', '-Xlint:-options', '-cp', JAR, '-d', out('classes'), ...files(path.join(HERE, 'src')), ...files(out('gen')));
java('d8.jar', 'com.android.tools.r8.D8', '--release', '--min-api', '28', '--lib', JAR, '--output', out('dex'), ...files(out('classes')));
run(path.join(JDK, 'bin/jar.exe'), '--update', '--no-manifest', '--file', out('app.apk'), '-C', out('dex'), 'classes.dex');
run(path.join(TOOLS, 'zipalign.exe'), '-P', '16', '-f', '4', out('app.apk'), out('aligned.apk'));

// Android accepts an update only with the same key, so it is made once and kept outside the project.
const KEYS = path.join(os.homedir(), '.bot-studio'), store = path.join(KEYS, 'android.p12'), pass = path.join(KEYS, 'android.pass');
if (!fs.existsSync(store)) {
  fs.mkdirSync(KEYS, { recursive: true });
  fs.writeFileSync(pass, randomBytes(24).toString('hex'), { mode: 0o600 });
  run(path.join(JDK, 'bin/keytool.exe'), '-genkeypair', '-keystore', store, '-storetype', 'PKCS12', '-storepass:file', pass, '-alias', 'bot-studio', '-keyalg', 'RSA', '-keysize', '3072', '-validity', '18000', '-dname', 'CN=Bot Studio');
}
fs.mkdirSync(path.join(ROOT, 'release'), { recursive: true });
const apk = path.join(ROOT, 'release/Bot-Studio.apk');
java('apksigner.jar', 'com.android.apksigner.ApkSignerTool', 'sign', '--ks', store, '--ks-pass', `file:${pass}`, '--ks-key-alias', 'bot-studio', '--v4-signing-enabled', 'false', '--out', apk, out('aligned.apk'));
console.log(java('apksigner.jar', 'com.android.apksigner.ApkSignerTool', 'verify', '--print-certs', apk).split('\n').find((l) => l.includes('SHA-256 digest'))?.trim());
fs.rmSync(OUT, { recursive: true, force: true });
console.log(`Built release/Bot-Studio.apk, version ${version}, ${Math.round(fs.statSync(apk).size / 1024)} KB`);
