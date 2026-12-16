// js/config.js
// Configuration: school identity, theming, thresholds, API endpoints.

export const CONFIG = {
    schoolName: "Sanskar Global School",
    logo: "assets/logo.webp",
    // Complaint categories (chosen by the student â€” no server-side AI).
    categories: [
        "Harassment",
        "Teacher Misconduct",
        "Infrastructure",
        "Bullying",
        "Academic",
        "Safety",
        "Mental Health",
        "Other",
    ],

    // Rating tags (allowlisted server-side too).
    ratingTags: ["Helpful", "Clear", "Fair", "Punctual", "Passionate", "Empathetic"],

    // Status groupings used across dashboards (one source of truth).
    statusGroups: {
        LIVE: ["published"],
        PENDING: ["pending", "moderated"],
        RESOLVED: ["resolved"],
        ARCHIVED: ["archived"],
    },

    // Voting Weights
    studentVote: 1,
    teacherVote: 10,

    // Thresholds
    falseThreshold: -50,

    tagline: "Speak Up. Stay Safe.",
};

// API Configuration
const API_BASE = '/api/v1';
export const API = {
    BASE: API_BASE,
    LOGIN: `${API_BASE}/auth/login`,
    REGISTER: `${API_BASE}/auth/register`,
    REGISTER_TEACHER: `${API_BASE}/auth/register/teacher`,
    CHECK_ID: `${API_BASE}/auth/check-id`,
    ME: `${API_BASE}/auth/me`,
    COMPLAINTS: `${API_BASE}/complaints`,
    MY_COMPLAINTS: `${API_BASE}/complaints/mine`,
    VERIFY: `${API_BASE}/complaints/verify`,
    LEADERBOARD: `${API_BASE}/leaderboard`,
    RATINGS: `${API_BASE}/ratings`,
    TEACHER_STUDENTS: `${API_BASE}/teachers/my-students`,
    TEACHER_REMOVE_STUDENT: `${API_BASE}/teachers/remove-student`,
    ADMIN_COMPLAINTS: `${API_BASE}/admin/complaints`,
    ADMIN_FLAGGED: `${API_BASE}/admin/flagged`,
    ADMIN_FALSE: `${API_BASE}/admin/false`,
    ADMIN_MODERATE: `${API_BASE}/admin/moderate`,
    ADMIN_RESOLVE: `${API_BASE}/admin/resolve`,
    ADMIN_ARCHIVE: `${API_BASE}/admin/archive`,
    ADMIN_AUDIT: `${API_BASE}/admin/audit`,
    ADMIN_USERS: `${API_BASE}/admin/users`,
    DEVELOPER_LOGIN: `${API_BASE}/auth/developer/login`,
    DEVELOPER_UNLOCK: `${API_BASE}/auth/developer/unlock`,
    DEVELOPER_TABLES: `${API_BASE}/developer/tables`,
    DEVELOPER_TABLE_SCHEMA: `${API_BASE}/developer/tables`,
    DEVELOPER_QUERY: `${API_BASE}/developer/query`,
    DEVELOPER_EXECUTE: `${API_BASE}/developer/execute`,
    DEVELOPER_AUDIT: `${API_BASE}/developer/audit`,
    DEVELOPER_USERS: `${API_BASE}/developer/users`,
    DEVELOPER_STATS: `${API_BASE}/developer/stats`,
    DEVELOPER_LOGS: `${API_BASE}/developer/logs`,
    NOTIFICATIONS_SUBSCRIBE: `${API_BASE}/notifications/subscribe`,
    NOTIFICATIONS_VAPID_KEY: `${API_BASE}/notifications/vapid-key`,
};

