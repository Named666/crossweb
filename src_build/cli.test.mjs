import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const framework = fileURLToPath(new URL('../', import.meta.url));

test('developer CLI routing, plugins and clean', {skip: process.platform !== 'win32'}, t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'crossweb cli '));
    t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
    fs.mkdirSync(path.join(cwd, 'thirdparty'));
    fs.copyFileSync(path.join(framework, 'thirdparty/nob.h'), path.join(cwd, 'thirdparty/nob.h'));
    for (const name of ['nob.c', 'src_build']) {
        fs.cpSync(path.join(framework, name), path.join(cwd, name), {recursive: true});
    }
    const compile = spawnSync('gcc', ['-o', 'nob.exe', 'nob.c'], {cwd, encoding:'utf8'});
    assert.equal(compile.status, 0, compile.stderr);
    function cli(args, status = 0) {
        const result = spawnSync(path.join(cwd, 'nob.exe'), args, {cwd, encoding:'utf8'});
        assert.equal(result.status, status, result.stderr + result.stdout);
        return result.stdout;
    }
    assert.match(cli(['android', 'init', '--help']), /--package/);
    assert.equal(cli(['v']), cli(['version']));
    assert.equal(fs.existsSync(path.join(cwd,'build')), false);
    cli(['dev','--port','65536'], 1);
    cli(['build','--typo'], 1);
    fs.mkdirSync(path.join(cwd,'src/plugins'), {recursive:true});
    cli(['plugin','init','example']);
    assert.match(cli(['plugin']), /local\s+example/);
    cli(['plugin','init','example'], 1);
    cli(['plugin','remove','../example'], 1);
    fs.mkdirSync(path.join(cwd,'build'));
    fs.mkdirSync(path.join(cwd,'web/dist'), {recursive:true});
    cli(['clean']);
    cli(['clean']);
    assert.equal(fs.existsSync(path.join(cwd,'web/dist')), false);
    assert.equal(fs.existsSync(path.join(cwd,'build')), false);
    assert.match(fs.readFileSync(path.join(cwd,'src/plugins/example/lib.c'),'utf8'), /PLUG_REGISTER/);
    cli(['plugin','remove','example']);
    assert.equal(fs.existsSync(path.join(cwd,'src/plugins/example')), false);
});

test('GCC cache reuses native objects and invalidates included headers and flags', {skip: process.platform !== 'win32'}, t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'crossweb gcc '));
    t.after(() => fs.rmSync(cwd, {recursive:true, force:true}));
    fs.mkdirSync(path.join(cwd, 'include files'));
    const header = path.join(cwd, 'include files', 'vendor.h');
    fs.writeFileSync(header, '#define VALUE 1\n');
    fs.writeFileSync(path.join(cwd,'vendor.c'), '#include "vendor.h"\nint vendor(void) {return VALUE;}\n');
    fs.writeFileSync(path.join(cwd,'main.c'), 'int vendor(void); int main(void) {return vendor();}\n');
    function build(flags = []) {
        const args = [path.join(framework,'src_build/cached_gcc.mjs'), '-I', 'include files',
            ...flags, 'main.c', 'vendor.c', '-o', 'app.exe'];
        const result = spawnSync(process.execPath, args, {cwd, encoding:'utf8'});
        assert.equal(result.status, 0, result.stderr);
        return result.stdout;
    }
    assert.match(build(), /2 compiled, 0 reused/);
    assert.match(build(), /0 compiled, 2 reused/);
    fs.writeFileSync(header, '#define VALUE 2\n');
    assert.match(build(), /1 compiled, 1 reused/);
    assert.equal(spawnSync(path.join(cwd,'app.exe')).status, 2);
    assert.match(build(['-O2']), /2 compiled, 0 reused/);
    assert.match(build(), /0 compiled, 2 reused/);
});
