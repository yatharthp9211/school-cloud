// js/app.js — bootstrap, routes (lazy views), global action dispatcher, drawer
import { router } from './router.js';
import { loadSession, loadTheme, toggleTheme, logout as stateLogout } from './state.js';
import { Auth } from './auth.js';
import { api } from './api.js';
import { showToast, showPrivacyPolicy } from './components.js';

import { LandingView } from '../views/landing.js';
import { LoginView } from '../views/login.js';
import { RegisterView } from '../views/register.js';
import { StudentDashboardView } from '../views/student_dashboard.js';
import { ComplaintFormView } from '../views/complaint_form.js';
import { TeacherDashboardView } from '../views/teacher_dashboard.js';
import { AdminDashboardView } from '../views/admin_dashboard.js';
import { AdminComplaintsView } from '../views/admin_complaints.js';
import { AdminAuditView } from '../views/admin_audit.js';
import { ComplaintsListView } from '../views/complaints_list.js';
import { LeaderboardView } from '../views/leaderboard.js';
import { RatingsView } from '../views/ratings.js';
import { ProfileView } from '../views/profile.js';
import { DeveloperLoginView } from '../views/developer_login.js';
import { DeveloperDashboardView } from '../views/developer_dashboard.js';

// ---------------------------------------------------------------------------
// Routes — statically linked views for instantaneous, resilient navigation
// ---------------------------------------------------------------------------
router.addRoute('/', () => LandingView);
router.addRoute('/login/student', () => LoginView('student'));
router.addRoute('/login/teacher', () => LoginView('teacher'));
router.addRoute('/login/admin', () => LoginView('admin'));
router.addRoute('/register/student', () => RegisterView('student'));
router.addRoute('/register/teacher', () => RegisterView('teacher'));

router.addRoute('/student', () => StudentDashboardView, { requiresAuth: true, role: 'student' });
router.addRoute('/complaint', () => ComplaintFormView, { requiresAuth: true, role: 'student' });
router.addRoute('/teacher', () => TeacherDashboardView, { requiresAuth: true, role: 'teacher' });
router.addRoute('/admin', () => AdminDashboardView, { requiresAuth: true, role: 'admin' });
router.addRoute('/admin/complaints', () => AdminComplaintsView, { requiresAuth: true, role: 'admin' });
router.addRoute('/admin/audit', () => AdminAuditView, { requiresAuth: true, role: 'admin' });
router.addRoute('/complaints', () => ComplaintsListView, { requiresAuth: true });
router.addRoute('/leaderboard', () => LeaderboardView, { requiresAuth: true });
router.addRoute('/ratings', () => RatingsView, { requiresAuth: true, role: 'student' });
router.addRoute('/profile', () => ProfileView, { requiresAuth: true });
router.addRoute('/developer/login', () => DeveloperLoginView);
router.addRoute('/developer', () => DeveloperDashboardView, { requiresAuth: true, role: 'developer' });

// ---------------------------------------------------------------------------
// Drawer (mobile nav)
// ---------------------------------------------------------------------------
function openDrawer() {
    document.querySelector('.drawer')?.classList.add('open');
    document.querySelector('.drawer')?.setAttribute('aria-hidden', 'false');
    document.querySelector('.drawer-backdrop')?.classList.add('open');
    document.querySelector('[data-action="open-drawer"]')?.setAttribute('aria-expanded', 'true');
}
function closeDrawer() {
    document.querySelector('.drawer')?.classList.remove('open');
    document.querySelector('.drawer')?.setAttribute('aria-hidden', 'true');
    document.querySelector('.drawer-backdrop')?.classList.remove('open');
    document.querySelector('[data-action="open-drawer"]')?.setAttribute('aria-expanded', 'false');
}

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawer();
});

// Tapping a drawer link navigates AND closes the drawer (a hashchange to the
// same path wouldn't re-render, leaving the drawer open).
document.addEventListener('click', (e) => {
    if (e.target.closest('.drawer-link')) closeDrawer();
});

function syncThemeIcons() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    document.querySelectorAll('[data-theme-icon]').forEach((el) => {
        el.textContent = dark ? 'light_mode' : 'dark_mode';
    });
    document.querySelectorAll('[data-action="theme-toggle"]').forEach((btn) => {
        btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
    });
}

// ---------------------------------------------------------------------------
// Global action dispatcher (no inline onclick, no window globals)
// ---------------------------------------------------------------------------
document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;

    const action = el.dataset.action;
    const btn = el;

    switch (action) {
        case 'theme-toggle':
            toggleTheme();
            syncThemeIcons();
            break;

        case 'open-drawer':
            e.preventDefault();
            openDrawer();
            break;

        case 'close-drawer':
            e.preventDefault();
            closeDrawer();
            break;

        case 'privacy-policy':
            e.preventDefault();
            showPrivacyPolicy();
            break;

        case 'logout':
            closeDrawer();
            Auth.logout();
            showToast('Signed out.');
            router.navigate('/');
            break;

        case 'vote': {
            btn.disabled = true;
            try {
                await api.voteComplaint(el.dataset.id, el.dataset.type);
                showToast('Vote recorded.');
                await router.refresh();
            } catch (err) {
                showToast(err.message || 'Could not vote.', 'error');
                btn.disabled = false;
            }
            break;
        }

        case 'verify':
        case 'reject':
            btn.disabled = true;
            try {
                const apiAction = action === 'verify' ? 'approve' : 'reject';
                const res = await api.verifyComplaint(el.dataset.id, apiAction);
                showToast(res.message || (action === 'verify' ? 'Complaint published.' : 'Complaint rejected.'));
                await router.refresh();
            } catch (err) {
                showToast(err.message || 'Could not update.', 'error');
                btn.disabled = false;
            }
            break;

        case 'resolve':
            btn.disabled = true;
            try {
                await api.markSolved(el.dataset.id);
                showToast('Complaint marked as resolved.');
                await router.refresh();
            } catch (err) {
                showToast(err.message || 'Could not resolve.', 'error');
                btn.disabled = false;
            }
            break;

        case 'archive':
            btn.disabled = true;
            try {
                await api.archiveComplaint(el.dataset.id);
                showToast('Complaint archived.');
                await router.refresh();
            } catch (err) {
                showToast(err.message || 'Could not archive.', 'error');
                btn.disabled = false;
            }
            break;

        case 'moderate': {
            btn.disabled = true;
            const decision = el.dataset.decision;
            try {
                const res = await api.moderate(el.dataset.id, decision);
                showToast(res.message || 'Complaint moderated.');
                await router.refresh();
            } catch (err) {
                showToast(err.message || 'Could not moderate.', 'error');
                btn.disabled = false;
            }
            break;
        }

        case 'export-csv': {
            const encoded = el.dataset.csv;
            if (!encoded) return;
            const csv = decodeURIComponent(encoded);
            const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'democrate-report.csv';
            a.click();
            URL.revokeObjectURL(url);
            showToast('Report downloaded.');
            break;
        }

        case 'load-more': {
            const container = document.getElementById(el.dataset.target);
            const hidden = container ? Array.from(container.querySelectorAll('[data-hidden-row]')) : [];
            hidden.slice(0, 10).forEach((row) => row.removeAttribute('data-hidden-row'));
            if (hidden.length <= 10) btn.remove();
            break;
        }

        default:
            break;
    }
});

// ---------------------------------------------------------------------------
// Web Push setup — enhancement only; all failures are silent
// ---------------------------------------------------------------------------
function urlBase64ToUint8Array(base64) {
    const padding = '='.repeat((4 - (base64.length % 4)) % 4);
    const b64 = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(b64);
    return new Uint8Array([...raw].map((c) => c.charCodeAt(0)));
}

function arrayBufferToBase64Url(buffer) {
    const bytes = new Uint8Array(buffer);
    let str = '';
    bytes.forEach((b) => (str += String.fromCharCode(b)));
    return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function setupPush() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    const reg = await navigator.serviceWorker.register('/sw.js');

    // Only subscribe when signed in and the user consents to notifications.
    if (!Auth.isLoggedIn() || Notification.permission !== 'granted') {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted' || !Auth.isLoggedIn()) return;
    }

    // Guard against https-only PushManager (localhost is treated as secure).
    if (!window.isSecureContext) return;

    const { public_key } = await api.getVapidKey();
    const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(public_key),
    });
    await api.subscribePush(
        sub.endpoint,
        arrayBufferToBase64Url(sub.getKey('p256dh')),
        arrayBufferToBase64Url(sub.getKey('auth')),
    );
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
    loadTheme();
    loadSession();
    setupPush().catch(() => {}); // notifications are optional, never block startup
    router.init('app');
});
