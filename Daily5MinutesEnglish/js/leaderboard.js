/* ========================================
   Leaderboard Module
   ======================================== */

document.addEventListener('DOMContentLoaded', () => {
  auth.onAuthStateChanged(async (user) => {
    let userData = null;
    if (user) {
      const data = DB.get();
      userData = data.users?.students?.[user.uid] || data.users?.admins?.[user.uid];
      if (userData) userData.id = user.uid;
    }
    setupRealtimeLeaderboard(userData);
  });
});

function setupRealtimeLeaderboard(currentUser) {
  window.__lbUser = currentUser;
  const container = document.getElementById('leaderboard-container');

  // Sync listener
  rtdb.ref('users/students').on('value', (snapshot) => {
    if (!snapshot.exists()) {
      container.innerHTML = `<div class="text-center py-5"><p class="text-muted" data-en="No students yet." data-ar="لا يوجد طلاب بعد.">No students yet.</p></div>`;
      if (window.ui) ui.translate(container);
      return;
    }

    const students = [];
    snapshot.forEach(child => {
      const s = child.val() || {};
      if (s.status === 'pending') return; // not in the class yet
      students.push({ id: child.key, ...s });
    });

    // Sort
    students.sort((a, b) => (b.totalScore || 0) - (a.totalScore || 0));

    // Render podium
    renderPodium(students.slice(0, 3));

    // Render Table
    let html = `
      <div class="leaderboard-table-wrapper">
        <table class="leaderboard-table">
          <thead>
            <tr>
              <th data-en="Rank" data-ar="المركز">Rank</th>
              <th data-en="Student" data-ar="الطالب">Student</th>
              <th data-en="Total Score" data-ar="إجمالي النقاط">Total Score</th>
            </tr>
          </thead>
          <tbody>
    `;

    students.forEach((s, idx) => {
      const isMe = currentUser && s.id === currentUser.id;
      const rank = idx + 1;
      let badge = rank;
      if (rank <= 3) badge = rank;

      html += `
        <tr class="${isMe ? 'highlight' : ''}">
          <td class="rank-number">${badge}</td>
          <td>
            <div class="student-name-cell">
              ${avatarHTML(s, 40)}
              <div>
                <div class="fw-bold">${escapeHTML(displayName(s))} ${isMe ? `<span class="badge bg-primary ms-1" data-en="(You)" data-ar="(أنت)">(You)</span>` : ''}</div>
                ${s.level ? `<div class="text-dim small" style="font-size:0.75rem">${escapeHTML(s.level)}</div>` : ''}
              </div>
            </div>
          </td>
          <td>
            <span class="score-badge">${fmtPoints(s.totalScore)}</span>
          </td>
        </tr>
      `;
    });

    html += '</tbody></table></div>';
    container.innerHTML = html;
    if (window.ui) ui.translate(container);
  });
}

// The table is built from strings, so a language switch has to rebuild it or
// the points unit and the labels stay in the previous language.
window.refreshDynamicContent = function () {
  if (window.__lbUser !== undefined) setupRealtimeLeaderboard(window.__lbUser);
};

function renderPodium(top3) {
  const container = document.getElementById('podium-container');
  if (!container) return;

  const [one, two, three] = top3;
  let html = '';

  // Rendered in rank order; .podium-card.first is lifted by CSS.
  if (one) html += renderPodiumCard(one, 1, 'first');
  if (two) html += renderPodiumCard(two, 2, 'second');
  if (three) html += renderPodiumCard(three, 3, 'third');

  container.innerHTML = html;
  if (window.ui) ui.translate(container);
}

function renderPodiumCard(s, rank, cls) {
  return `
    <div class="podium-card ${cls} animate-up">
      <div class="podium-rank">${rank}</div>
      <div class="podium-avatar">${s.photo && String(s.photo).startsWith('data:image/')
        ? `<img src="${s.photo}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">`
        : getInitials(displayName(s))}</div>
      <div class="podium-name">${escapeHTML(displayName(s))}</div>
      <div class="podium-score">${fmtPoints(s.totalScore)}</div>
    </div>
  `;
}

function escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
