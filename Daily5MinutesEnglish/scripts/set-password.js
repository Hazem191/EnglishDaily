/**
 * Set a password for an existing account in the seed files.
 *
 *   node scripts/set-password.js <teacher-email> "<new password>"
 *
 * Updates db.json and lib/seed-data.json (the file the serverless API seeds
 * Redis from). If a local development store exists it is updated too.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const [, , email, password] = process.argv;

if (!email || !password) {
  console.error('Usage: node scripts/set-password.js <email> "<new password>"');
  process.exit(1);
}
if (password.length < 6) {
  console.error('Password must be at least 6 characters.');
  process.exit(1);
}

const hash = crypto.createHash('sha256').update(String(password)).digest('hex');
const targets = [
  path.join(__dirname, '..', 'db.json'),
  path.join(__dirname, '..', 'lib', 'seed-data.json'),
  path.join(__dirname, '..', 'data', 'db.local.json')
];

let updated = 0;
for (const file of targets) {
  if (!fs.existsSync(file)) continue;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.warn(`Skipping ${file}: ${err.message}`);
    continue;
  }
  const buckets = [data.users?.admins || {}, data.users?.students || {}];
  let touched = false;
  for (const bucket of buckets) {
    for (const user of Object.values(bucket)) {
      if ((user.email || '').trim().toLowerCase() === email.trim().toLowerCase()) {
        user.password = hash;
        touched = true;
      }
    }
  }
  if (touched) {
    fs.writeFileSync(file, JSON.stringify(data, null, 4), 'utf8');
    console.log(`Updated ${path.relative(process.cwd(), file)}`);
    updated++;
  }
}

if (!updated) {
  console.error(`No account found with email ${email} in the seed files.`);
  process.exit(1);
}
