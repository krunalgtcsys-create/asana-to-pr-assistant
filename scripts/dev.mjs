import { spawn } from 'node:child_process';

const children = [];
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    // A process group contains npm and the actual workspace server.
    try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
  }
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));
for (const name of ['backend', 'frontend']) {
  const child = spawn('npm', ['run', 'dev', '--workspace', name], {
    detached: true,
    stdio: 'inherit',
    env: process.env
  });
  children.push(child);
  child.on('error', error => {
    console.error(`Unable to start ${name}: ${error.message}`);
    stop(1);
  });
  child.on('exit', code => {
    if (!stopping) {
      console.error(`${name} exited; stopping the other server.`);
      stop(code || 1);
    }
  });
}
