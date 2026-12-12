import fs from 'node:fs';
import path from 'node:path';

const packageName = process.argv[2];
const values = {
    __PACKAGE_MANGLED__: packageName.replaceAll('.', '_'),
    __PACKAGE_PATH__: packageName.replaceAll('.', '/'),
    __PACKAGE__: packageName,
    com_example_crossweb: packageName.replaceAll('.', '_'),
    'com/example/crossweb': packageName.replaceAll('.', '/'),
    'com.example.crossweb': packageName
};
const nativeDir = 'android/app/src/main/c';
const excluded = new Set(['android', 'ios', 'js', 'guest-js', 'permissions']);

function copyNativeFile(src, dst, substitutions) {
    let content = fs.readFileSync(src);
    // Placeholders are ASCII. Keep the original bytes of comments and literals.
    if (substitutions) {
        content = Buffer.from(content.toString('latin1').replace(substitutions, key => values[key]), 'latin1');
    }
    if (fs.existsSync(dst) && fs.readFileSync(dst).equals(content)) return;
    fs.writeFileSync(dst, content);
}

// This directory is generated from src/plugins. Remove obsolete inputs as well
// as copying new ones so CMake sees plugin renames and removals.
function syncPlugins(src, dst) {
    fs.mkdirSync(dst, {recursive:true});
    const stale = new Set(fs.readdirSync(dst));
    for (const entry of fs.readdirSync(src, {withFileTypes:true})) {
        const name = entry.name;
        if (name.startsWith('.')) continue;
        const source = path.join(src, name);
        const target = path.join(dst, name);
        if (entry.isDirectory() && !excluded.has(name)) {
            if (stale.has(name) && !fs.lstatSync(target).isDirectory()) fs.unlinkSync(target);
            syncPlugins(source, target);
        } else if (entry.isFile() && /\.[ch]$/.test(name)) {
            if (stale.has(name) && !fs.lstatSync(target).isFile()) fs.rmSync(target, {recursive:true});
            copyNativeFile(source, target, /__PACKAGE_MANGLED__|__PACKAGE_PATH__|__PACKAGE__|com_example_crossweb|com\/example\/crossweb|com\.example\.crossweb/g);
        } else continue;
        stale.delete(name);
    }
    for (const name of stale) fs.rmSync(path.join(dst, name), {recursive:true});
}

fs.mkdirSync(nativeDir, {recursive:true});
for (const name of ['android_bridge.c', 'ipc.c', 'ipc.h', 'plug.c', 'plug.h']) {
    copyNativeFile(path.join('src', name), path.join(nativeDir, name),
        name === 'android_bridge.c' ? /__PACKAGE_MANGLED__|__PACKAGE_PATH__/g : null);
}
syncPlugins('src/plugins', path.join(nativeDir, 'plugins'));
