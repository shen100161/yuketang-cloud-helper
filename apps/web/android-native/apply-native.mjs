import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, '..');
const androidDir = path.join(webDir, 'android');

if (!fs.existsSync(androidDir)) {
  console.error('android/ directory does not exist. Run `npx cap add android` first.');
  process.exit(1);
}

// 1. Copy native Java plugin & Foreground Service + MainActivity
const javaTargetDir = path.join(androidDir, 'app/src/main/java/cn/yktcloud/helper');
fs.mkdirSync(javaTargetDir, { recursive: true });
for (const file of ['MainActivity.java', 'MonitorKeepAliveService.java', 'YktNativePlugin.java']) {
  fs.copyFileSync(path.join(__dirname, file), path.join(javaTargetDir, file));
}

// 2. Add OkHttp dependency to app/build.gradle
const appGradlePath = path.join(androidDir, 'app/build.gradle');
let gradle = fs.readFileSync(appGradlePath, 'utf8');
if (!gradle.includes('com.squareup.okhttp3:okhttp')) {
  gradle = gradle.replace(
    /dependencies\s*\{/,
    `dependencies {\n    implementation 'com.squareup.okhttp3:okhttp:4.12.0'`,
  );
  fs.writeFileSync(appGradlePath, gradle, 'utf8');
}

// Bump versionCode / versionName cleanly
gradle = fs.readFileSync(appGradlePath, 'utf8');
gradle = gradle.replace(/versionCode\s+\d+/, 'versionCode 2');
gradle = gradle.replace(/versionName\s+"[^"]+"/, 'versionName "2.1.1"');
fs.writeFileSync(appGradlePath, gradle, 'utf8');

// 3. Patch AndroidManifest.xml with permissions, cleartext, and Foreground Service
const manifestPath = path.join(androidDir, 'app/src/main/AndroidManifest.xml');
let manifest = fs.readFileSync(manifestPath, 'utf8');

const permissions = [
  'android.permission.INTERNET',
  'android.permission.WAKE_LOCK',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
];

for (const perm of permissions) {
  if (!manifest.includes(perm)) {
    manifest = manifest.replace(
      '<application',
      `    <uses-permission android:name="${perm}" />\n\n    <application`,
    );
  }
}

if (!manifest.includes('usesCleartextTraffic')) {
  manifest = manifest.replace(
    '<application',
    '<application\n        android:usesCleartextTraffic="true"',
  );
}

if (!manifest.includes('MonitorKeepAliveService')) {
  const serviceXml = `
        <service
            android:name=".MonitorKeepAliveService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="dataSync" />
    </application>`;
  manifest = manifest.replace('</application>', serviceXml);
}

fs.writeFileSync(manifestPath, manifest, 'utf8');
console.log('Applied native OkHttp + Foreground Service plugin to Android project.');
