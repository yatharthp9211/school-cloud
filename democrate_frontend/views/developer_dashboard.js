import { api } from '../js/api.js';
import { Auth } from '../js/auth.js';
import { ThemeToggle, esc, showToast, Unauthorized, Footer } from '../js/components.js';
import { router } from '../js/router.js';

export const DeveloperDashboardView = {
    render: async () => {
        const user = Auth.getCurrentUser();
        if (!user || user.role !== 'developer') {
            return Unauthorized();
        }

        // Fetch basic stats (fallback if endpoints missing)
        const stats = await api.developerStats().catch(() => ({ users: 0, complaints: 0, false_reports: 0 }));

        return `
            <header class="navbar">
                <div class="nav-inner">
                    <a class="nav-brand" href="#/">
                        <span class="material-symbols-outlined" style="color:var(--color-gold)">terminal</span>
                        <span>Democrate · Developer</span>
                    </a>
                    <nav class="nav-links">
                        ${ThemeToggle()}
                        <button class="btn btn-soft btn-sm" data-action="logout">Logout</button>
                    </nav>
                </div>
            </header>
            <main id="app-main" style="padding:2rem 0 3rem;max-width:900px;margin:0 auto">
                <header class="animate-fade-in">
                    <span class="eyebrow">Administration</span>
                    <h1 class="display" style="font-size:1.9rem;margin-top:.2rem">Developer Console</h1>
                    <p class="muted small">Direct database access and audit logs.</p>
                </header>
                
                <section class="grid grid-cols-1 sm:grid-cols-3 gap-4" style="margin-top:1.5rem">
                    <div class="stat animate-fade-in">
                        <div class="stat-value" style="color:var(--color-ink)">${stats.users?.total || 0}</div>
                        <div class="stat-label">Total Users</div>
                    </div>
                    <div class="stat animate-fade-in">
                        <div class="stat-value" style="color:var(--color-ink)">${stats.complaints?.total || 0}</div>
                        <div class="stat-label">Complaints</div>
                    </div>
                    <div class="stat animate-fade-in">
                        <div class="stat-value" style="color:var(--color-ink)">${stats.false_reports || 0}</div>
                        <div class="stat-label">False Reports</div>
                    </div>
                </section>

                <div class="card card-padded" style="margin-top:2rem">
                    <h2 class="display" style="font-size:1.2rem;margin-bottom:1rem">SQL Console</h2>
                    <div class="field">
                        <textarea class="input" id="sql-input" rows="4" placeholder="SELECT * FROM users LIMIT 10;" style="font-family:monospace"></textarea>
                    </div>
                    <div class="flex gap-2 flex-wrap" style="margin-top:1rem">
                        <button class="btn btn-primary btn-sm" id="btn-run-query">Run Query (Read)</button>
                        <button class="btn btn-danger btn-sm" id="btn-run-execute">Execute (Write)</button>
                        <button class="btn btn-soft btn-sm" id="btn-view-tables">List Tables</button>
                        <button class="btn btn-soft btn-sm" id="btn-view-users">List Users</button>
                    </div>
                    <div id="query-result" style="margin-top:1rem"></div>
                </div>

                <div class="card card-padded" style="margin-top:2rem">
                    <div class="flex justify-between items-center" style="margin-bottom:1rem">
                        <h2 class="display" style="font-size:1.2rem">
                            <span class="material-symbols-outlined" style="vertical-align:middle;font-size:1.3rem;color:var(--color-gold)">terminal</span>
                            Server Logs
                        </h2>
                        <div class="flex gap-2">
                            <label class="small muted" style="display:flex;align-items:center;gap:.3rem;cursor:pointer">
                                <input type="checkbox" id="log-auto-refresh" checked>
                                Auto-refresh
                            </label>
                            <button class="btn btn-soft btn-sm" id="btn-refresh-logs">Refresh</button>
                            <button class="btn btn-danger btn-sm" id="btn-clear-logs">Clear</button>
                        </div>
                    </div>
                    <div id="server-logs-container"
                         style="background:var(--color-ink,#1B2530);color:#d4d4d4;font-family:'Fira Code','Cascadia Code',monospace;font-size:.75rem;line-height:1.6;padding:1rem;border-radius:var(--radius-lg,12px);max-height:500px;overflow-y:auto;white-space:pre-wrap;word-break:break-all">
                        <span class="muted">Loading logs…</span>
                    </div>
                    <div class="flex justify-between items-center" style="margin-top:.5rem">
                        <span class="small muted" id="log-count-label"></span>
                        <select id="log-level-filter" class="input" style="width:auto;padding:.25rem .5rem;font-size:.75rem">
                            <option value="ALL">All levels</option>
                            <option value="ERROR">ERROR only</option>
                            <option value="WARNING">WARNING+</option>
                            <option value="INFO">INFO+</option>
                            <option value="DEBUG">DEBUG+</option>
                        </select>
                    </div>
                </div>

                <div class="card card-padded" style="margin-top:2rem">
                    <div class="flex justify-between items-center" style="margin-bottom:1rem">
                        <h2 class="display" style="font-size:1.2rem">Audit Log</h2>
                        <button class="btn btn-soft btn-sm" id="btn-load-audit">Refresh Audit</button>
                    </div>
                    <div id="audit-table-container"></div>
                </div>

                ${Footer()}
            </main>
        `;
    },

    init: () => {
        const sqlInput = document.getElementById('sql-input');
        const resultDiv = document.getElementById('query-result');

        document.getElementById('btn-run-query')?.addEventListener('click', async () => {
            if (!sqlInput.value.trim()) return showToast('Enter SQL first.', 'error');
            try {
                const res = await api.developerQuery(sqlInput.value.trim());
                if (res.columns && res.rows && res.rows.length > 0) {
                    const header = res.columns.map((c) => `<th>${esc(c)}</th>`).join('');
                    const body = res.rows.map((row) => `<tr>${res.columns.map((c) => `<td class="small">${esc(row[c])}</td>`).join('')}</tr>`).join('');
                    resultDiv.innerHTML = `
                        <div class="small muted" style="margin-bottom:.5rem">${res.row_count} row(s) returned</div>
                        <div style="overflow-x:auto">
                            <table class="tbl"><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>
                        </div>
                    `;
                } else {
                    resultDiv.innerHTML = '<span class="small muted">No results.</span>';
                }
            } catch (err) {
                resultDiv.innerHTML = `<span class="small" style="color:var(--color-danger)">${esc(err.message)}</span>`;
            }
        });

        document.getElementById('btn-run-execute')?.addEventListener('click', async () => {
            if (!sqlInput.value.trim()) return showToast('Enter SQL first.', 'error');
            try {
                const res = await api.developerExecute(sqlInput.value.trim());
                resultDiv.innerHTML = `<span class="badge badge-success">${esc(res.message)}</span>`;
            } catch (err) {
                resultDiv.innerHTML = `<span class="small" style="color:var(--color-danger)">${esc(err.message)}</span>`;
            }
        });

        document.getElementById('btn-view-tables')?.addEventListener('click', () => {
            sqlInput.value = 'SELECT name FROM sqlite_master WHERE type="table";';
            document.getElementById('btn-run-query').click();
        });

        document.getElementById('btn-view-users')?.addEventListener('click', () => {
            sqlInput.value = 'SELECT id, name, role, is_active FROM users LIMIT 50;';
            document.getElementById('btn-run-query').click();
        });

        // ---- Server Logs ----
        const logsContainer = document.getElementById('server-logs-container');
        const logCountLabel = document.getElementById('log-count-label');
        const logLevelFilter = document.getElementById('log-level-filter');
        const autoRefreshCheckbox = document.getElementById('log-auto-refresh');
        let logRefreshTimer = null;
        let _allLogLines = [];

        const LEVEL_PRIORITY = { DEBUG: 0, INFO: 1, WARNING: 2, ERROR: 3, CRITICAL: 4 };
        const LEVEL_COLORS = {
            ERROR: '#f87171', CRITICAL: '#f87171',
            WARNING: '#fbbf24',
            INFO: '#93c5fd',
            DEBUG: '#9ca3af',
        };

        function renderLogs() {
            const filter = logLevelFilter?.value || 'ALL';
            const minPrio = filter === 'ALL' ? -1 : (LEVEL_PRIORITY[filter] ?? 0);
            const filtered = _allLogLines.filter(l => (LEVEL_PRIORITY[l.level] ?? 0) >= minPrio);

            if (!filtered.length) {
                logsContainer.innerHTML = '<span style="color:#6b7280">No log entries.</span>';
                logCountLabel.textContent = '';
                return;
            }

            const html = filtered.map(l => {
                const color = LEVEL_COLORS[l.level] || '#d4d4d4';
                const ts = l.ts ? l.ts.replace('T', ' ').slice(0, 19) : '';
                const lvl = (l.level || '').padEnd(8);
                return `<span style="color:#6b7280">${esc(ts)}</span>  <span style="color:${color};font-weight:${l.level === 'ERROR' || l.level === 'CRITICAL' ? '700' : '400'}">${esc(lvl)}</span>  ${esc(l.msg || '')}`;
            }).join('\n');

            logsContainer.innerHTML = html;
            logCountLabel.textContent = `${filtered.length} of ${_allLogLines.length} entries`;

            // Auto-scroll to bottom
            logsContainer.scrollTop = logsContainer.scrollHeight;
        }

        async function fetchLogs() {
            try {
                const res = await api.developerLogs(500);
                _allLogLines = res.lines || [];
                renderLogs();
            } catch (err) {
                logsContainer.innerHTML = `<span style="color:#f87171">Failed to load logs: ${esc(err.message)}</span>`;
            }
        }

        function startAutoRefresh() {
            stopAutoRefresh();
            logRefreshTimer = setInterval(fetchLogs, 5000); // every 5 seconds
        }
        function stopAutoRefresh() {
            if (logRefreshTimer) { clearInterval(logRefreshTimer); logRefreshTimer = null; }
        }

        document.getElementById('btn-refresh-logs')?.addEventListener('click', fetchLogs);
        document.getElementById('btn-clear-logs')?.addEventListener('click', async () => {
            try {
                await api.developerClearLogs();
                _allLogLines = [];
                renderLogs();
                showToast('Log buffer cleared.');
            } catch (err) {
                showToast(err.message || 'Failed to clear logs.', 'error');
            }
        });
        logLevelFilter?.addEventListener('change', renderLogs);
        autoRefreshCheckbox?.addEventListener('change', () => {
            if (autoRefreshCheckbox.checked) startAutoRefresh();
            else stopAutoRefresh();
        });

        fetchLogs(); // initial load
        if (autoRefreshCheckbox?.checked) startAutoRefresh();

        // Cleanup timer when navigating away
        const _origHashChange = window.onhashchange;
        const cleanup = () => { stopAutoRefresh(); window.removeEventListener('hashchange', cleanup); };
        window.addEventListener('hashchange', cleanup);

        const loadAudit = async () => {
            const container = document.getElementById('audit-table-container');
            if (!container) return;
            try {
                const entries = await api.developerAudit({ limit: 50 });
                if (!entries.length) {
                    container.innerHTML = '<span class="small muted">No audit logs found.</span>';
                    return;
                }
                const rows = entries.map(e => `
                    <tr>
                        <td class="small muted">${new Date(e.timestamp).toLocaleString()}</td>
                        <td class="small"><strong>${esc(e.user_id || 'System')}</strong></td>
                        <td class="small"><span class="badge badge-neutral">${esc(e.action)}</span></td>
                        <td class="small">${esc(e.target_id || '-')}</td>
                        <td class="small muted truncate" style="max-width:200px" title="${esc(e.details)}">${esc(e.details || '-')}</td>
                        <td class="small muted">${esc(e.ip_address)}</td>
                    </tr>
                `).join('');
                container.innerHTML = `
                    <div style="overflow-x:auto">
                        <table class="tbl" style="width:100%;text-align:left">
                            <thead><tr><th>Time</th><th>User</th><th>Action</th><th>Target</th><th>Details</th><th>IP</th></tr></thead>
                            <tbody>${rows}</tbody>
                        </table>
                    </div>
                `;
            } catch (err) {
                container.innerHTML = `<span class="small" style="color:var(--color-danger)">Failed to load audit logs.</span>`;
            }
        };

        document.getElementById('btn-load-audit')?.addEventListener('click', loadAudit);
        loadAudit(); // load initially
    }
};
