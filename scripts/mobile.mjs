import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const mobileDir = path.join(root, 'mobile');

function run(cmd, args, cwd = mobileDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}`));
    });
    child.on('error', reject);
  });
}

function hasCommand(cmd) {
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' });
  return probe.status === 0;
}

async function runFlutter(args) {
  if (hasCommand('flutter')) {
    return run('flutter', args, mobileDir);
  }
  if (process.platform !== 'win32' && hasCommand('nix-shell')) {
    const escaped = args.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ');
    return run('nix-shell', ['-p', 'flutter', '--run', `flutter ${escaped}`], mobileDir);
  }
  throw new Error('Flutter SDK not found in PATH (and nix-shell is unavailable). Install Flutter or run inside nix-shell -p flutter.');
}

function dartDefineArgs() {
  const serverUrl = process.env.PHOTOSCOUT_SERVER_URL?.trim();
  return serverUrl ? [`--dart-define=PHOTOSCOUT_SERVER_URL=${serverUrl}`] : [];
}

async function main() {
  const target = process.argv[2] || 'android';
  const action = process.argv[3] || 'build';

  if (target === 'analyze') {
    await runFlutter(['analyze']);
    return;
  }
  if (target === 'test') {
    await runFlutter(['test']);
    return;
  }

  if (target === 'android') {
    if (action === 'build') {
      console.log('Building shared Flutter Android debug & release APKs...');
      await runFlutter(['build', 'apk', '--debug', ...dartDefineArgs()]);
      await runFlutter(['build', 'apk', '--release', ...dartDefineArgs()]);
      console.log('\nAPKs written under mobile/build/app/outputs/flutter-apk/');
    } else if (action === 'install') {
      const apk = path.join(mobileDir, 'build', 'app', 'outputs', 'flutter-apk', 'app-debug.apk');
      if (!fs.existsSync(apk)) {
        console.log('Debug APK not found. Building first...');
        await runFlutter(['build', 'apk', '--debug', ...dartDefineArgs()]);
      }
      console.log('Installing to connected Android device via adb...');
      await run('adb', ['install', '-r', apk], root);
      console.log('\nInstalled PhotoScout on connected Android device.');
    } else if (action === 'run') {
      await runFlutter(['run', ...dartDefineArgs()]);
    } else {
      console.error(`Unknown Android action: ${action}`);
      process.exit(1);
    }
    return;
  }

  if (target === 'ios') {
    if (process.platform !== 'darwin') {
      console.log('Building iOS binaries requires macOS and Xcode.');
      console.log('GitHub Actions (.github/workflows/mobile.yml) builds PhotoScout-unsigned.ipa on macos-14.');
      return;
    }
    console.log('Building unsigned Flutter iOS release app...');
    await runFlutter(['build', 'ios', '--release', '--no-codesign', ...dartDefineArgs()]);
    console.log('\nSuccess! iOS build output is in mobile/build/ios/iphoneos/Runner.app');
    return;
  }

  console.error(`Unknown target: ${target}. Expected android | ios | analyze | test`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
