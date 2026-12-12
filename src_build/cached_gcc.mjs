// GCC compile-and-link commands emitted by the Windows builders use .c inputs.
// Hash the preprocessed translation unit so nested includes and generated headers
// participate in the key even when a checkout preserves file timestamps.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function gcc(args, options = {}) {
    const result = spawnSync('gcc', args, { stdio: 'inherit', ...options });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('gcc failed with exit code ' + result.status);
    return result;
}

function digest(value) {
    return createHash('sha256').update(value).digest('hex');
}

// GCC's -MF output escapes whitespace in paths and wraps lines with backslash.
// Preserve ordinary Windows backslashes and the colon in drive letters.
function dependencies(file) {
    const rule = fs.readFileSync(file, 'utf8').replace(/^object:\s*/, '').replace(/\\\r?\n/g, ' ');
    return (rule.match(/(?:\\[ \t#]|[^\s])+/g) ?? []).map(
        token => path.resolve(token.replace(/\\([ \t#])/g, '$1').replaceAll('$$', '$'))
    );
}

function build(args) {
    const flags = [];
    const sources = new Map();
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '-o') { i++; continue; }
        if (['-include', '-I', '-isystem', '-D'].includes(arg)) {
            flags.push(arg, args[++i]);
        } else if (arg.endsWith('.c')) {
            sources.set(i, arg);
        } else if (!arg.startsWith('-l')) {
            flags.push(arg);
        }
    }

    const cache = path.resolve('build/cache/gcc');
    fs.mkdirSync(cache, { recursive: true });
    const scratch = fs.mkdtempSync(path.join(cache, 'work-'));
    try {
        const toolchain = gcc(['-v'], {stdio:'pipe', encoding:'utf8'}).stderr;
        const cc1 = gcc(['-print-prog-name=cc1'], {stdio:'pipe', encoding:'utf8'}).stdout.trim();
        const compilerEnv = ['PATH', 'CPATH', 'C_INCLUDE_PATH', 'COMPILER_PATH', 'GCC_EXEC_PREFIX',
            'SOURCE_DATE_EPOCH', 'DEPENDENCIES_OUTPUT'].map(name => process.env[name]);
        const identity = JSON.stringify([toolchain, cc1, fs.statSync(cc1).mtimeMs, compilerEnv, process.cwd(), flags]);
        const stamps = new Map();
        function stamp(file) {
            if (!stamps.has(file)) {
                const st = fs.statSync(file, {throwIfNoEntry:false, bigint:true});
                stamps.set(file, st ? [st.size, st.mtimeNs, st.ctimeNs].join('/') : null);
            }
            return stamps.get(file);
        }
        let compiled = 0;
        for (const [index, source] of sources) {
            const recordPath = path.join(cache, digest(identity + source) + '.json');
            let record;
            if (fs.existsSync(recordPath)) record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
            if (record && fs.existsSync(record.object) &&
                record.inputs.every(([file, previous]) => stamp(file) === previous)) {
                args[index] = record.object;
                continue;
            }

            const input = path.join(scratch, 'source.i');
            const depfile = path.join(scratch, 'source.d');
            const started = Date.now();
            gcc([...flags, '-MD', '-MF', depfile, '-MT', 'object', '-E', source, '-o', input]);
            const key = createHash('sha256').update(identity).update(fs.readFileSync(input)).digest('hex');
            const object = path.join(cache, key + '.o');
            if (!fs.existsSync(object)) {
                const temporary = path.join(scratch, 'result.o');
                gcc([...flags, '-x', 'cpp-output', '-c', input, '-o', temporary]);
                try {
                    fs.renameSync(temporary, object);
                } catch (error) {
                    // Another builder may have published and opened the same object.
                    if (!fs.existsSync(object)) throw error;
                }
                compiled++;
            }
            // Publish the dependency record only after the object is complete.
            // Files edited during preprocessing must be scanned again next build.
            const inputs = dependencies(depfile).map(file => [file, stamp(file)]);
            if (inputs.every(([, mark]) => mark && Number(mark.split('/')[1]) / 1e6 < started)) {
                const pending = path.join(scratch, 'record.json');
                fs.writeFileSync(pending, JSON.stringify({object, inputs}));
                fs.renameSync(pending, recordPath);
            }
            args[index] = object;
        }
        console.log('GCC objects: ' + compiled + ' compiled, ' + (sources.size - compiled) + ' reused');
        gcc(args);
    } finally {
        fs.rmSync(scratch, {recursive:true, force:true});
    }
}

try { build(process.argv.slice(2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
