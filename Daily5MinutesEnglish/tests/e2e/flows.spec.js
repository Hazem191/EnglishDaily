// End-to-end coverage of the flows the app is actually used for.
// Run with: npm run test:e2e   (needs Chrome, or `npx playwright install chromium`)
const { test, expect } = require('@playwright/test');

const TEACHER = { email: 'REDACTED', password: 'test1234' };

const uniqueEmail = (tag) => `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e4)}@example.com`;

async function register(page, { name, email }) {
  await page.goto('/login.html');
  await page.getByRole('button', { name: /^Register$|تسجيل/i }).click();
  await page.fill('#register-name', name);
  await page.fill('#register-email', email);
  await page.fill('#register-password', 'test1234');
  await page.fill('#register-confirm-password', 'test1234');
  await page.locator('#register-form button[type="submit"]').click();
  await page.waitForURL(/student\.html/, { timeout: 20000 });
  await page.waitForSelector('#quiz-area .prep-card', { timeout: 20000 });
  // The preparation screen gates the quiz: tick all five, then start.
  const boxes = page.locator('#quiz-area .prep-check');
  const count = await boxes.count();
  for (let i = 0; i < count; i += 1) await boxes.nth(i).check();
  await page.locator('#prep-start').click();
  await page.waitForSelector('#quiz-area .quiz-option', { timeout: 20000 });
}

async function answerEverything(page) {
  for (;;) {
    const options = page.locator('#quiz-area .quiz-option');
    if (await options.count()) await options.first().click();
    const finish = page.locator('#quiz-area button', { hasText: /Finish|إنهاء/ });
    if (await finish.count()) {
      await finish.first().click();
      return;
    }
    const next = page.locator('#quiz-area button', { hasText: /Next|التالي/ });
    if (!(await next.count())) return;
    await next.first().click();
  }
}

async function teacherLogin(page) {
  await page.goto('/admin-login.html');
  await page.fill('#admin-email', TEACHER.email);
  await page.fill('#admin-password', TEACHER.password);
  await page.locator('#admin-login-form button[type="submit"]').click();
  await page.waitForURL(/teacher\.html/, { timeout: 20000 });
  await page.waitForSelector('#attendance-report', { timeout: 20000 });
}

test.describe('Daily English', () => {
  test('landing page links to sign in', async ({ page }) => {
    await page.goto('/index.html');
    await expect(page).toHaveTitle(/Daily English/i);
    await page.getByRole('link', { name: /Create student account|إنشاء حساب طالب/i }).click();
    await expect(page).toHaveURL(/login\.html/);
  });

  test('student registers, answers the quiz and sees a result', async ({ page }) => {
    const email = uniqueEmail('student');
    await register(page, { name: 'Playwright Student', email });

    const firstQuestion = await page.locator('#quiz-area .question-text').first().textContent();
    expect(firstQuestion?.length).toBeGreaterThan(3);

    await answerEverything(page);
    await expect(page.locator('#quiz-area')).toContainText(/\d+\s*\/\s*\d+/, { timeout: 15000 });

    // Reload: the day's result comes back from the server, not from memory.
    await page.reload();
    await expect(page.locator('#quiz-area')).toContainText(/Done for today|finished today|انتهيت/i, { timeout: 20000 });
  });

  test('a saved score survives a fresh browser profile', async ({ browser, page }) => {
    const email = uniqueEmail('persist');
    await register(page, { name: 'Persisted Student', email });
    await answerEverything(page);
    await expect(page.locator('#quiz-area')).toContainText(/\d+\s*\/\s*\d+/, { timeout: 15000 });

    // Brand new context = empty localStorage. Only the server can supply the score.
    const fresh = await browser.newContext();
    const freshPage = await fresh.newPage();
    await freshPage.goto('/leaderboard.html');
    await expect(freshPage.locator('#leaderboard-container')).toContainText('Persisted Student', { timeout: 20000 });
    await fresh.close();
  });

  test('leaderboard lists the student with points', async ({ page }) => {
    const email = uniqueEmail('board');
    await register(page, { name: 'Board Student', email });
    await answerEverything(page);
    await expect(page.locator('#quiz-area')).toContainText(/\d+\s*\/\s*\d+/, { timeout: 15000 });

    await page.goto('/leaderboard.html');
    const row = page.locator('.leaderboard-table tbody tr', { hasText: 'Board Student' });
    await expect(row).toHaveCount(1, { timeout: 20000 });
    await expect(row).toContainText('pts');
  });

  test('two tabs cannot submit the same day twice', async ({ page, context }) => {
    const email = uniqueEmail('twice');
    await register(page, { name: 'Double Tab', email });

    const second = await context.newPage();
    await second.goto('/student.html');
    await second.waitForSelector('#quiz-area .prep-card', { timeout: 20000 });
    const secondBoxes = second.locator('#quiz-area .prep-check');
    for (let i = 0; i < await secondBoxes.count(); i += 1) await secondBoxes.nth(i).check();
    await second.locator('#prep-start').click();
    await second.waitForSelector('#quiz-area .quiz-option', { timeout: 20000 });

    await answerEverything(page);
    await expect(page.locator('#quiz-area')).toContainText(/\d+\s*\/\s*\d+/, { timeout: 15000 });

    await answerEverything(second);
    await expect(second.locator('#quiz-area')).toContainText(/already|بالفعل|Done for today|انتهيت/i, { timeout: 20000 });

    await page.goto('/leaderboard.html');
    const row = page.locator('.leaderboard-table tbody tr', { hasText: 'Double Tab' });
    await expect(row).toHaveCount(1, { timeout: 20000 });
    const points = Number((await row.innerText()).match(/(\d+)\s*pts/)?.[1] || 0);
    expect(points).toBeLessThanOrEqual(5); // one quiz, not two
  });

  test('teacher signs in and sees the student submission', async ({ page }) => {
    const email = uniqueEmail('seen');
    await register(page, { name: 'Seen Student', email });
    await answerEverything(page);
    await expect(page.locator('#quiz-area')).toContainText(/\d+\s*\/\s*\d+/, { timeout: 15000 });

    await teacherLogin(page);
    await expect(page.locator('#attendance-report')).toContainText('Seen Student', { timeout: 20000 });
    await page.click('.dashboard-tab[data-tab="students"]');
    await expect(page.locator('#students-list-container')).toContainText('Seen Student', { timeout: 20000 });
  });

  test('teacher adds a question and publishes today\'s exam', async ({ page }) => {
    await teacherLogin(page);

    await page.click('.dashboard-tab[data-tab="add-question"]');
    const questionText = `E2E question ${Date.now()}`;
    await page.fill('#q-text', questionText);
    await page.selectOption('#q-type', 'grammar');
    await page.fill('#q-correct', 'goes');
    const options = page.locator('.option-value');
    await options.nth(0).fill('goes');
    await options.nth(1).fill('go');
    await page.click('#btn-add-question');
    await expect(page.locator('#toast-container')).toContainText(/saved|تم/i, { timeout: 15000 });

    await page.click('.dashboard-tab[data-tab="view-questions"]');
    await expect(page.locator('#questions-list-container')).toContainText(questionText, { timeout: 20000 });

    await page.click('.dashboard-tab[data-tab="exam-builder"]');
    const boxes = page.locator('#question-picker input[type=checkbox]');
    await expect(boxes.first()).toBeVisible({ timeout: 20000 });
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    await page.click('button:has-text("Publish exam")');
    await expect(page.locator('#exam-settings-summary')).toContainText(/Exam set|محدد/i, { timeout: 15000 });
  });

  test('a teacher account created in the dashboard can sign in', async ({ page, browser }) => {
    await teacherLogin(page);

    const email = uniqueEmail('teacher');
    await page.click('.dashboard-tab[data-tab="database"]');
    await page.fill('#teacher-name', 'Second Teacher');
    await page.fill('#teacher-email', email);
    await page.fill('#teacher-password', 'test1234');
    await page.click('#btn-add-teacher');
    await expect(page.locator('#toast-container')).toContainText(/created|تم إنشاء/i, { timeout: 15000 });

    const fresh = await browser.newContext();
    const freshPage = await fresh.newPage();
    await freshPage.goto('/admin-login.html');
    await freshPage.fill('#admin-email', email);
    await freshPage.fill('#admin-password', 'test1234');
    await freshPage.locator('#admin-login-form button[type="submit"]').click();
    await freshPage.waitForURL(/teacher\.html/, { timeout: 20000 });
    await expect(freshPage.locator('#nav-user-name')).toContainText('Second Teacher', { timeout: 20000 });
    await fresh.close();
  });

  test('signing out ends the session, wrong password is rejected', async ({ page }) => {
    const email = uniqueEmail('signout');
    await register(page, { name: 'Sign Out Student', email });

    await page.click('button:has-text("Sign Out")');
    await page.waitForURL(/login\.html/, { timeout: 20000 });

    // A protected page must bounce back to login once the session is gone.
    await page.goto('/student.html');
    await page.waitForURL(/login\.html/, { timeout: 20000 });

    await page.fill('#login-email', TEACHER.email);
    await page.fill('#login-password', 'not-the-password');
    await page.locator('#login-form button[type="submit"]').click();
    await expect(page.locator('#login-error')).toContainText(/Incorrect|غير صحيحة|خطأ/i, { timeout: 15000 });
  });

  test('the database API refuses anonymous writes', async ({ request }) => {
    const response = await request.post('/api/db', { data: { wipeResults: true } });
    expect(response.status()).toBe(401);
  });
});

test.describe('teacher housekeeping', () => {
  test('wiping results clears the server and the leaderboard', async ({ page }) => {
    const email = uniqueEmail('wipe');
    await register(page, { name: 'Wipe Target', email });
    await answerEverything(page);
    await expect(page.locator('#quiz-area')).toContainText(/\d+\s*\/\s*\d+/, { timeout: 15000 });

    await teacherLogin(page);
    await page.click('.dashboard-tab[data-tab="database"]');
    await page.click('button:has-text("Wipe Results")');
    await page.click('.confirm-dialog [data-action="confirm"]');
    // The student stays enrolled; only the results go away.
    await expect(page.locator('#attendance-report')).toContainText(/0 of|0 من/, { timeout: 20000 });
    await expect(page.locator('#attendance-report')).toContainText('Not submitted');

    await page.goto('/leaderboard.html');
    const row = page.locator('.leaderboard-table tbody tr', { hasText: 'Wipe Target' });
    await expect(row).toContainText('0 pts', { timeout: 20000 });
  });

  test('a deleted question stays deleted', async ({ page }) => {
    await teacherLogin(page);
    await page.click('.dashboard-tab[data-tab="add-question"]');
    const questionText = `Delete me ${Date.now()}`;
    await page.fill('#q-text', questionText);
    await page.selectOption('#q-type', 'grammar');
    await page.fill('#q-correct', 'a');
    const options = page.locator('.option-value');
    await options.nth(0).fill('a');
    await options.nth(1).fill('b');
    await page.click('#btn-add-question');
    await expect(page.locator('#toast-container')).toContainText(/saved|تم/i, { timeout: 15000 });

    await page.click('.dashboard-tab[data-tab="view-questions"]');
    const item = page.locator('.question-item', { hasText: questionText });
    await expect(item).toHaveCount(1, { timeout: 20000 });
    await item.locator('.btn-delete').click();
    await page.click('.confirm-dialog [data-action="confirm"]');
    await expect(page.locator('.question-item', { hasText: questionText })).toHaveCount(0, { timeout: 15000 });

    await page.reload();
    await page.click('.dashboard-tab[data-tab="view-questions"]');
    await expect(page.locator('.question-item', { hasText: questionText })).toHaveCount(0, { timeout: 20000 });
  });

  test('a student rename survives a reload', async ({ page }) => {
    const email = uniqueEmail('rename');
    await register(page, { name: 'Old Name', email });
    await page.click('#tab-profile');
    await page.fill('#profile-name', 'New Name');
    await page.click('button:has-text("Save changes")');
    await expect(page.locator('#toast-container')).toContainText(/updated|تم/i, { timeout: 15000 });

    await page.reload();
    await expect(page.locator('#welcome-msg')).toContainText('New Name', { timeout: 20000 });
  });
});
