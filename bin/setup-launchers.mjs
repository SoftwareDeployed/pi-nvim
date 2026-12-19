import fs from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const launcher = join(repo, 'bin/pi-nvim');
fs.accessSync(launcher, fs.constants.X_OK);
const bashrc = join(homedir(), '.bashrc');
const source = `source '${join(repo, '.bashrc.example').replaceAll("'", "'\\''")}'`;
const configPath = fs.realpathSync(join(process.env.PASEO_HOME || join(homedir(), '.paseo'), 'config.json'));
const original = fs.readFileSync(configPath, 'utf8');
const config = JSON.parse(original);
// Paseo replaces its entire default list when terminalProfiles is specified.
const prompt = '{{{prompt}}}';
const profiles = config.daemon.terminalProfiles ??= [
  { id: 'claude', name: 'Claude Code', command: 'claude', args: [prompt], icon: 'claude' },
  { id: 'codex', name: 'Codex', command: 'codex', args: [prompt], icon: 'codex' },
  { id: 'opencode', name: 'OpenCode', command: 'opencode', args: [`--prompt=${prompt}`], icon: 'opencode' },
];
let pi = profiles.find(profile => profile.id === 'pi');
if (!pi) {
  pi = { id: 'pi', name: 'Pi', icon: 'pi' };
  profiles.push(pi);
}
Object.assign(pi, { command: launcher, args: ['start', prompt] });
if (JSON.stringify(config) !== JSON.stringify(JSON.parse(original))) {
  const tmp = `${configPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, configPath);
}
if (!fs.existsSync(bashrc) || !fs.readFileSync(bashrc, 'utf8').split('\n').includes(source)) {
  fs.appendFileSync(bashrc, `\n# pi-nvim terminal launcher\n${source}\n`);
}
console.log('Open a new Bash shell and run paseo reload.');
