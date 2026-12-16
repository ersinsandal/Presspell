import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';

export function assertBoundary() {
  if (process.getuid?.() !== 1000) throw new Error('CAPTURE_USER_INVALID');
  const interfaces = readdirSync('/sys/class/net');
  if (interfaces.length !== 1 || interfaces[0] !== 'lo') throw new Error('NETWORK_NAMESPACE_NOT_ISOLATED');
  const mount = readFileSync('/proc/self/mountinfo', 'utf8').split('\n').map(line => line.split(' - ')[0]?.split(' ')).find(parts => parts?.[4] === '/');
  if (!mount?.[5]?.split(',').includes('ro')) throw new Error('ROOT_NOT_READ_ONLY');
  const status = readFileSync('/proc/self/status', 'utf8');
  if (!/^NoNewPrivs:\s*1$/m.test(status) || !/^Seccomp:\s*2$/m.test(status) || !/^CapEff:\s*0+$/m.test(status)) throw new Error('PROCESS_BOUNDARY_UNAVAILABLE');
  const filter = spawnSync('/usr/local/bin/capture-no-network', ['--probe'], { encoding: 'utf8' });
  if (filter.status !== 0 || filter.stdout.trim() !== 'socket-filter-ok') throw new Error('SOCKET_FILTER_UNAVAILABLE');
}
