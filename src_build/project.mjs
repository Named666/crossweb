import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

const root = process.cwd();
const configFile = 'crossweb.json';
const defaults = { appName: 'Crossweb', windowTitle: 'Crossweb', port: 5173, hotreload: true };
const json = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const settings = () => ({ ...defaults, ...(fs.existsSync(configFile) ? json(configFile) : {}) });
function save(file, data) {
    fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2) + '\n');
    fs.renameSync(file + '.tmp', file);
}
function fail(message) { throw new Error(message); }
function run(exe, args, options = {}) {
    if (verbose) console.error(exe, ...args);
    const result = spawnSync(exe, args, { stdio: 'inherit', ...options });
    if (result.error) throw result.error;
    if (result.status !== 0) fail(exe + ' failed (' + result.status + ')');
}
function npm(args, cwd) {
    const cli = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
    if (!fs.existsSync(cli)) fail('Install Node.js with npm next to node.exe.');
    run(process.execPath, [cli, ...args], { cwd });
}
const flag = short => ({ type: 'boolean', ...(short && {short}) });
const value = short => ({ type: 'string', ...(short && {short}) });
let verbose = false;
function options(args, schema, positional = false) {
    return parseArgs({ args, options: schema, allowPositionals: positional });
}
function portNumber(input) {
    const n = Number(input);
    if (!Number.isInteger(n) || n < 1 || n > 65535) fail('Port must be between 1 and 65535.');
    return n;
}
function clean() {
    for (const dir of ['build', 'web/dist', 'android/app/build', 'android/app/.cxx', 'android/build']) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
async function init(args) {
    const {values: o, positionals} = options(args, {
        force: flag('f'), directory: value('d'), template: value('t'),
        'app-name': value('A'), 'window-title': value('W')
    }, true);
    if (positionals.length > 1) fail('Usage: init [project-name] [options]');
    const dest = path.resolve(o.directory ?? positionals[0] ?? '.');
    let name = o['app-name'] ?? positionals[0] ?? path.basename(dest);
    let title = o['window-title'];
    if (!positionals.length && process.stdin.isTTY && (!title || !o['app-name'])) {
        const ui = createInterface({input: process.stdin, output: process.stdout});
        try {
            if (!o['app-name']) name = await ui.question('App name [' + name + ']: ') || name;
            if (!title) title = await ui.question('Window title [' + name + ']: ') || name;
        } finally { ui.close(); }
    }
    const existing = fs.existsSync(dest) && fs.readdirSync(dest).length;
    if (existing && dest !== root && !o.force) fail('Destination is nonempty. Use --force to initialize it.');
    if (fs.existsSync(path.join(dest, 'web')) && !o.force) fail('web already exists. Use --force to initialize it.');
    for (const item of ['src', 'src_build', 'templates', 'thirdparty']) {
        const source = path.join(root, item);
        if (dest.startsWith(source + path.sep) || dest === source) fail('Choose a directory outside the framework sources.');
    }
    fs.mkdirSync(dest, { recursive: true });
    if (dest !== root) {
        for (const item of ['nob.c', 'src', 'src_build', 'templates', 'thirdparty']) {
            fs.cpSync(item, path.join(dest, item), {
                recursive: true,
                force: false,
                filter: source => !['.git','.gradle','.cxx','build','node_modules'].includes(path.basename(source))
            });
        }
        run('gcc', ['-o', 'nob.exe', 'nob.c'], { cwd: dest });
    }
    npm(['create', '--yes', 'vite@latest', 'web', '--', '--template', o.template ?? 'vanilla', ...(o.force ? ['--overwrite'] : [])], dest);
    if (!fs.existsSync(path.join(dest, 'web/package.json'))) fail('Frontend scaffolding did not finish.');
    save(path.join(dest, configFile), {...defaults, appName: name, windowTitle: title ?? name});
    npm(['install'], path.join(dest, 'web'));
}
async function configure() {
    const cfg = settings();
    const ui = createInterface({input: process.stdin, output: process.stdout});
    try {
        for (const [key, label] of [['appName','App name'], ['windowTitle','Window title'], ['port','Development port'], ['hotreload','Hot reload (true/false)']]) {
            const answer = await ui.question(label + ' [' + cfg[key] + ']: ');
            if (!answer) continue;
            if (key === 'hotreload' && !['true','false'].includes(answer)) fail('Choose true or false.');
            cfg[key] = key === 'port' ? portNumber(answer) : key === 'hotreload' ? answer === 'true' : answer;
        }
        cfg.androidPackage = await ui.question('Android package [' + (cfg.androidPackage ?? 'com.example.crossweb') + ']: ') || cfg.androidPackage || 'com.example.crossweb';
        if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(cfg.androidPackage)) fail('Invalid Android package.');
        const envInput = await ui.question('Build environment as JSON [' + JSON.stringify(cfg.env ?? {}) + ']: ');
        if (envInput) {
            const env = JSON.parse(envInput);
            if (!env || Array.isArray(env) || typeof env !== 'object' ||
                Object.entries(env).some(([key,val]) => !key || key.includes('=') || typeof val !== 'string')) {
                fail('Expected an object with environment variable names and string values.');
            }
            cfg.env = env;
        }
        save(configFile, cfg);
        for (;;) {
            const action = (await ui.question('Action [done, android init, frontend init, plugin]: ')).trim();
            if (!action || action === 'done') break;
            if (action === 'android init') run(process.env.CROSSWEB_CLI, ['android','init','--package',cfg.androidPackage,'--app-name',cfg.appName]);
            else if (action === 'frontend init') {
                if (fs.existsSync('web')) fail('web already exists.');
                npm(['create','--yes','vite@latest','web','--','--template','vanilla'], root);
                npm(['install'],'web');
            } else if (action === 'plugin') {
                listPlugins();
                plugin((await ui.question('Plugin command and name: ')).trim().split(/\s+/));
            } else console.error('Unknown action.');
        }
    } finally { ui.close(); }
}
async function desktop(args, dev, hotreload) {
    const schema = dev ? {
        port: value('p'), open: flag('o'), verbose: flag('v'), release: flag(),
        'no-watch': flag(), 'add-to-watch': {...value(), multiple:true}, 'no-dev-server': flag()
    } : {
        output: value('o'), debug: flag('d'), clean: flag('c'), verbose: flag('v'),
        'no-minify': flag(), 'no-sourcemaps': flag()
    };
    const {values:o} = options(args, schema);
    verbose = o.verbose;
    const cfg = settings();
    Object.assign(process.env, cfg.env);
    const port = portNumber(o.port ?? cfg.port);
    const out = path.resolve(o.output ?? 'build/bundle');
    const bundleMarker = path.join(out, '.crossweb-bundle');
    if (!dev && fs.existsSync(out) && fs.readdirSync(out).length && !fs.existsSync(bundleMarker)) {
        fail('Choose an empty directory or an existing Crossweb bundle for --output.');
    }
    if (o.clean) {
        if (fs.existsSync(bundleMarker)) {
            for (const entry of ['web','crossweb.exe','WebView2Loader.dll']) {
                fs.rmSync(path.join(out, entry), {recursive:true, force:true});
            }
        }
        fs.rmSync('build', {recursive:true, force:true});
        fs.rmSync('web/dist', {recursive:true, force:true});
    }
    fs.mkdirSync('build', {recursive:true});
    const watch = dev && !o.release && !o['no-watch'] && (hotreload ?? cfg.hotreload);
    const debug = dev ? !o.release : o.debug;
    const header = path.resolve('build/app_settings.h');
    const headerText = '#define CROSSWEB_WINDOW_TITLE ' + JSON.stringify(cfg.windowTitle) + '\n' +
        '#define CROSSWEB_DEV_PORT ' + (dev ? port : 0) + '\n';
    if (!fs.existsSync(header) || fs.readFileSync(header, 'utf8') !== headerText) fs.writeFileSync(header, headerText);
    const env = {...process.env, CROSSWEB_APP_HEADER:header, CROSSWEB_DEBUG:debug ? '1':'0',
        CROSSWEB_EXTRA_WATCH:(o['add-to-watch'] ?? []).map(f => fs.realpathSync(f)).join(';')};
    const stage = 'build/nob_stage2.exe';
    run(process.execPath, ['src_build/cached_gcc.mjs','-o',stage,'src_build/nob_stage2.c','-DCROSSWEB_TARGET_WIN64_GCC', ...(watch ? ['-DCROSSWEB_HOTRELOAD=1'] : [])]);
    run(stage, ['--build-only'], {env});
    const vite = path.resolve('web/node_modules/vite/bin/vite.js');
    if (dev && o['no-dev-server']) return;
    if (dev) {
        let server;
        try {
            server = spawn(process.execPath, [vite,'--port',String(port),'--strictPort', ...(o.open ? ['--open'] : [])], {cwd:'web',stdio:'inherit'});
            for (let i = 0; i < 300; i++) {
                await new Promise(r => setTimeout(r,100));
                if (server.exitCode !== null) fail('Vite exited during startup.');
                try { if ((await fetch('http://localhost:' + port)).ok) break; } catch {}
                if (i === 299) fail('Vite startup timed out.');
            }
            run('build/crossweb.exe', [], {env});
        } finally { server?.kill(); }
    } else {
        npm(['run','build','--','--base=./', ...(o['no-minify'] ? ['--minify=false'] : []), ...(o['no-sourcemaps'] ? ['--sourcemap=false'] : [])], 'web');

        fs.mkdirSync(out, {recursive:true});
        fs.writeFileSync(bundleMarker, 'Crossweb Windows bundle\n');
        for (const f of ['crossweb.exe','WebView2Loader.dll']) fs.copyFileSync(path.join('build', f), path.join(out,f));
        fs.cpSync('web/dist',path.join(out,'web'),{recursive:true});
        console.log('Windows bundle:', out);
    }
}

function launchAndroidDev(packageName) {
    function shell(...args) {
        const result = spawnSync('adb', ['shell', ...args], {encoding:'utf8'});
        if (result.error) throw result.error;
        if (result.status !== 0) fail(result.stderr.trim() || 'adb shell failed');
        return result.stdout.trim();
    }
    const packages = shell('pm', 'list', 'packages', '-U', '--user', 'current', packageName);
    const entry = packages.split(/\r?\n/).find(line => line.startsWith('package:' + packageName + ' '));
    const uid = entry?.match(/\buid:(\d+)\b/)?.[1];
    if (!uid) fail('Could not determine Android UID for ' + packageName);
    const since = shell('date', '+%s');
    if (!/^\d+$/.test(since)) fail('Could not read Android device time');
    run('adb', ['shell','am','start','-n',packageName + '/.MainActivity']);
    console.log('Following IPC logs for ' + packageName + '. Press Ctrl+C to stop.');
    run('adb', ['logcat','--uid=' + uid,'-T', since + '.000','-v','threadtime','CrosswebIPC:D','*:S']);
}

async function ensureDevice() {
    const query = (exe, args) => {
        const result = spawnSync(exe, args, {encoding:'utf8', timeout:5000});
        return result.status === 0 ? result.stdout.trim() : '';
    };
    const devices = query('adb', ['devices']).split(/\r?\n/).slice(1).filter(Boolean);
    let child;
    if (!devices.length && !process.env.ANDROID_SERIAL) {
        const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
        if (!sdk) fail('Set ANDROID_HOME or connect an authorized Android device.');
        const emulator = path.join(sdk,'emulator','emulator.exe');
        const avds = query(emulator,['-list-avds']).split(/\r?\n/).filter(Boolean);
        const avd = process.env.CROSSWEB_AVD ?? (avds.includes('Medium_Phone_API_36') ? 'Medium_Phone_API_36' : avds[0]);
        if (!avds.includes(avd)) fail('Connect an Android device or create an emulator in Android Studio.');
        child = spawn(emulator,['-avd',avd,'-no-snapshot','-gpu','off'],{detached:true,stdio:'ignore'});
    } else {
        const selected = process.env.ANDROID_SERIAL
            ? devices.filter(line => line.split(/\s+/)[0] === process.env.ANDROID_SERIAL)
            : devices;
        if (selected.length !== 1 || !/\s(device|offline)$/.test(selected[0])) {
            fail('Select one authorized device using ANDROID_SERIAL. Check adb devices.');
        }
    }
    let promptedForUnlock = false;
    try {
        for (let attempt = 0; attempt < 180; attempt++) {
            if (child && child.exitCode !== null) fail('Android emulator exited during startup.');
            if (query('adb',['shell','getprop','sys.boot_completed']) === '1' &&
                query('adb',['shell','pm','path','android']).startsWith('package:')) {
                const user = query('adb',['shell','am','get-current-user']);
                const state = query('adb',['shell','am','get-started-user-state',user]);
                if (state === 'RUNNING_UNLOCKED') return;
                if (state === 'RUNNING_LOCKED' && !promptedForUnlock) {
                    console.log('Unlock the Android device to continue launching the app.');
                    promptedForUnlock = true;
                }
            }
            await new Promise(resolve => setTimeout(resolve,1000));
        }
        fail(promptedForUnlock ? 'Timed out waiting for the Android user to unlock.' : 'Timed out waiting for Android to finish starting.');
    } finally { child?.unref(); }
}

const localPlugins = 'src/plugins';
const modules = 'web/node_modules';
function packagePlugin(dir) {
    const manifest = path.join(dir, 'package.json');
    if (!fs.existsSync(manifest)) return;
    const data = json(manifest);
    const folder = data.crossweb?.plugin === 'native' ? path.join(dir, 'native') : dir;
    const conventional = data.name?.split('/').pop().startsWith('crossweb-plugin-');
    if ((conventional || folder !== dir) &&
        ['lib.c','src/plugin.c'].some(file => fs.existsSync(path.join(folder, file)))) return folder;
}
function listPlugins() {
    for (const entry of fs.readdirSync(localPlugins, {withFileTypes:true})) {
        if (entry.isDirectory()) console.log('local  ', entry.name);
    }
    if (!fs.existsSync(modules)) return;
    function inspect(dir) {
        if (packagePlugin(dir)) console.log('package', json(path.join(dir,'package.json')).name);
    }
    for (const entry of fs.readdirSync(modules, {withFileTypes:true})) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const dir = path.join(modules,entry.name);
        if (entry.name.startsWith('@')) {
            for (const child of fs.readdirSync(dir)) inspect(path.join(dir,child));
        } else inspect(dir);
    }
}
function plugin([action, name, ...extra]) {
    if (!action) return listPlugins();
    if (extra.length || !/^(?:@[a-z0-9][a-z0-9_-]*\/)?[a-z][a-z0-9_-]*$/.test(name ?? '') ||
        !['init','add','update','remove'].includes(action)) fail('Usage: plugin <init|add|update|remove> <name>');
    const id = name.split('/').pop().replace(/^crossweb-plugin-/, '').replaceAll('-', '_');
    if (!/^[a-z][a-z0-9_]*$/.test(id)) fail('Expected a plugin name after crossweb-plugin-.');
    const dest = path.join(localPlugins,id);
    const marker = path.join(dest,'.crossweb-package');
    const managed = fs.existsSync(marker) && fs.readFileSync(marker,'utf8') === name;
    if (action === 'remove') {
        if (!fs.existsSync(dest)) fail('Plugin is not installed.');
        if ((fs.existsSync(marker) || name.includes('/')) && !managed) fail('Package name differs from installed plugin.');
        if (managed) npm(['uninstall',name],'web');
        fs.rmSync(dest,{recursive:true});
        return;
    }
    if (action === 'update' && !managed) fail('Only installed package plugins can be updated.');
    if (action !== 'update' && fs.existsSync(dest)) fail('Plugin already exists: ' + dest);
    if (action === 'init') {
        if (name.includes('/')) fail('Use an unscoped name for a local plugin.');
        fs.mkdirSync(dest);
        save(path.join(dest, 'package.json'), {name:'crossweb-plugin-' + id, version:'0.1.0'});
        fs.writeFileSync(path.join(dest, 'lib.c'), `#include "../../plug.h"

static bool invoke(const char *command, const char *payload, RespondCallback respond) {
    (void)command;
    if (respond) respond(payload ? payload : "null");
    return true;
}

static Plugin plugin = { .name = "${id}", .version = 100, .invoke = invoke };
PLUG_REGISTER(plugin)
`);
        return;
    }
    const temp = fs.mkdtempSync('src/.plugin-');
    try {
        // Validate the published package before changing project dependencies.
        const staging = path.resolve(temp);
        fs.writeFileSync(path.join(staging, 'package.json'), '{"private":true}');
        npm(['install', '--ignore-scripts', '--no-save', name + '@latest'], staging);
        const pkg = path.join(staging, 'node_modules', name);
        const native = packagePlugin(pkg);
        if (!native) fail('Package must contain a Crossweb native plugin. See docs/CLI.md for the package layout.');
        fs.cpSync(native, path.join(temp, 'new'), {recursive:true, filter: src => path.basename(src) !== 'node_modules'});
        fs.writeFileSync(path.join(temp, 'new/.crossweb-package'), name);
        npm(['install', name + '@' + json(path.join(pkg, 'package.json')).version], 'web');
        if (managed) fs.renameSync(dest,path.join(temp,'old'));
        try { fs.renameSync(path.join(temp,'new'),dest); }
        catch (error) {
            if (managed) fs.renameSync(path.join(temp,'old'),dest);
            throw error;
        }
    } finally { fs.rmSync(temp,{recursive:true,force:true}); }
}
try {
    const [command, reload, ...args] = process.argv.slice(2);
    if (command === 'init') await init(args);
    else if (command === 'dev' || command === 'build') await desktop(args,command === 'dev',reload === 'default' ? undefined : reload === 'true');
    else if (command === 'android-dev-launch') launchAndroidDev(args[0]);
    else if (command === 'device') await ensureDevice();
    else if (command === 'android') {
        const cfg = settings();
        const [action,...rest] = args;
        const forwarded = ['android',action];
        if (action === 'init') forwarded.push('--package',cfg.androidPackage ?? 'com.example.crossweb','--app-name',cfg.appName);
        if (reload !== 'default') forwarded.push('--hotreload=' + reload);
        run(process.env.CROSSWEB_CLI, [...forwarded,...rest], {env:{...process.env,...cfg.env,CROSSWEB_ANDROID_CONFIGURED:'1'}});
    }
    else if (command === 'plugin') plugin(args);
    else {
        options(args,{});
        if (command === 'config') await configure();
        else if (command === 'clean') clean();
        else fail('Unknown project command: ' + command);
    }
} catch (error) {
    console.error('Crossweb:',error.message);
    process.exitCode = 1;
}

