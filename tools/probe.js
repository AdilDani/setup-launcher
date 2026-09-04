'use strict';
/**
 * Developer probe: inspect what the window layer sees, or dry-run a plan.
 *
 *   node tools/probe.js windows        list manageable windows
 *   node tools/probe.js monitors       list monitors and work areas
 *   node tools/probe.js run <file>     execute a plan file
 *   node tools/probe.js resolve <app>  show how an app name resolves
 */
const fs = require('fs');
const win32 = require('../src/win32');
const { runSetup } = require('../src/runner');
const { resolveApp } = require('../src/apps');

const [, , cmd, arg] = process.argv;

const pad = (s, n) => String(s == null ? '-' : s).padEnd(n);

async function main() {
  switch (cmd) {
    case 'monitors':
      console.log(JSON.stringify(win32.listMonitors(), null, 2));
      break;

    case 'windows': {
      const ws = win32.listWindows();
      console.log(`${ws.length} window(s)\n`);
      for (const w of ws) {
        const b = w.bounds || {};
        console.log(pad(w.process, 24) + pad(`${b.x},${b.y} ${b.w}x${b.h}`, 22) +
                    pad(w.maximized ? 'max' : '', 5) + pad(w.className, 28) + String(w.title).slice(0, 40));
      }
      break;
    }

    case 'resolve':
      console.log(JSON.stringify(resolveApp(arg), null, 2));
      break;

    case 'run': {
      const setup = JSON.parse(fs.readFileSync(arg, 'utf8'));
      const res = await runSetup(setup, (e) => {
        if (e.phase === 'step-start') console.log(`\n> ${e.message}`);
        else console.log(`  [${e.level || e.phase}] ${e.message}`);
      });
      process.exitCode = res.ok ? 0 : 1;
      break;
    }

    default:
      console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].split('/**')[1]);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
