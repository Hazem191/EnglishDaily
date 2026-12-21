// Fresh data for every run: seed the local store from db.json with a known
// teacher password so the suite can sign in.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

module.exports = async () => {
  const root = path.join(__dirname, '..');
  const dir = path.join(root, '.test-data');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  const seed = JSON.parse(fs.readFileSync(path.join(root, 'db.json'), 'utf8'));
  seed.users = seed.users || {};
  seed.users.admins = {
    'admin-1': {
      id: 'admin-1',
      name: 'Ms Test Teacher',
      email: 'REDACTED',
      password: sha256(process.env.E2E_TEACHER_PASSWORD || 'test1234'),
      role: 'teacher'
    }
  };
  seed.users.students = {};
  seed.dailyResults = {};
  seed.config = { quizSize: 5, currentExamDate: null, currentExamQuestions: [], examSeed: null };

  fs.writeFileSync(path.join(dir, 'db.local.json'), JSON.stringify(seed, null, 2));
};
