const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const appDirectory = join(__dirname, '..');
const javaHome = process.env.JAVA_HOME;
const executable = name => join(javaHome || '', 'bin', `${name}${process.platform === 'win32' ? '.exe' : ''}`);
if (!javaHome || !['java', 'javac', 'jlink'].every(name => existsSync(executable(name)))) {
  console.error('JAVA_HOME must point to a complete JDK 17 containing java, javac and jlink.');
  process.exit(1);
}
const javaVersion = spawnSync(executable('java'), ['-version'], { encoding: 'utf8' });
const versionText = `${javaVersion.stdout || ''}\n${javaVersion.stderr || ''}`;
if (javaVersion.status !== 0 || !/version "17(?:[.\"])/.test(versionText)) {
  console.error('JAVA_HOME must point to JDK 17 for this Android build.');
  process.exit(1);
}
const environment = { ...process.env, NODE_ENV: 'production', CI: '1' };
const expoCli = require.resolve('expo/bin/cli');
const prebuild = spawnSync(process.execPath, [expoCli, 'prebuild', '--platform', 'android', '--no-install'], { cwd: appDirectory, env: environment, stdio: 'inherit' });
if (prebuild.error || prebuild.status !== 0) process.exit(prebuild.status || 1);
const androidDirectory = join(appDirectory, 'android');
// A debug keystore is machine-local and must not be committed. Create one for
// fresh checkouts; this key is for testing, not public distribution.
const debugKeystore = join(androidDirectory, 'app', 'debug.keystore');
if (!existsSync(debugKeystore)) {
  const keytool = executable('keytool');
  if (!existsSync(keytool)) { console.error('JDK keytool is required to create the local debug keystore.'); process.exit(1); }
  const key = spawnSync(keytool, ['-genkeypair', '-keystore', debugKeystore, '-storepass', 'android', '-keypass', 'android', '-alias', 'androiddebugkey', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', 'CN=Android Debug,O=Android,C=US'], { stdio: 'inherit' });
  if (key.error || key.status !== 0) process.exit(key.status || 1);
}
const gradleArgs = ['assembleRelease', '-PreactNativeArchitectures=arm64-v8a', '--init-script', '../scripts/short-native-build.gradle', '--no-daemon', '--max-workers=2'];
const gradle = process.platform === 'win32'
  ? spawnSync('cmd.exe', ['/d', '/s', '/c', `gradlew.bat ${gradleArgs.join(' ')}`], { cwd: androidDirectory, env: environment, stdio: 'inherit' })
  : spawnSync('./gradlew', gradleArgs, { cwd: androidDirectory, env: environment, stdio: 'inherit' });
if (gradle.error || gradle.status !== 0) process.exit(gradle.status || 1);
console.log('ARM64 release APK: apps/mobile/android/app/build/outputs/apk/release/app-release.apk');
console.log('The local release is signed with the Android debug key; use a private release key for distribution.');
