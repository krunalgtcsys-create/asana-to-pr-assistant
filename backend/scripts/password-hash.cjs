const { randomBytes, scryptSync } = require('node:crypto');
async function main() {
  if (process.stdin.isTTY) throw new Error('Pass the password on stdin, not as an argument. See README.md.');
  process.stdin.setEncoding('utf8');
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 514) throw new Error('Use a password of 12 to 512 characters.');
  }
  const password = input.replace(/\r?\n$/, '');
  if (password.length < 12 || password.length > 512) throw new Error('Use a password of 12 to 512 characters.');
  const salt = randomBytes(16);
  console.log('scrypt$' + salt.toString('hex') + '$' + scryptSync(password, salt, 64).toString('hex'));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
