const ACCOUNTS_KEY = 'ycg_accounts_v2';
const LEGACY_ACCOUNTS_KEY = 'ycg_accounts';
const SESSION_KEY = 'ycg_session_v2';
const LEGACY_SESSION_KEY = 'ycg_user';
const EDITS_KEY = 'ycg_content_edits_v1';
const EMAIL_LOG_KEY = 'ycg_email_log_v1';
const RESET_CODES_KEY = 'ycg_reset_codes_v1';
const EDITS_CLOUD_META_KEY = 'ycg_content_edits_cloud_meta_v1';

const EDITABLE_CONFIG = {
    'roster.html': [
        '#competitiveRoster .player-card',
        '#competitiveRoster .player-card .player-info h3',
        '#competitiveRoster .player-card .player-info .player-role',
        '#competitiveRoster .player-card .player-info p',
        '#competitiveRoster .player-card .player-info .stat-value',
        '#competitiveRoster .player-card .player-info .tracker-link',
        '#creativeRoster .player-card',
        '#creativeRoster .player-card .player-info h3',
        '#creativeRoster .player-card .player-info .player-role',
        '#creativeRoster .player-card .player-info p',
        '#creativeRoster .player-card .player-info .stat-value',
        '#creativeRoster .player-card .player-info .tracker-link'
    ],
    'social.html': [
        '#social-hero .hero-content h1',
        '#social-hero .hero-content p',
        '#social-hero .stats .stat-number',
        '#social-hero .stats .stat-label',
        '#social-platforms > .container > p',
        '#social-platforms .social-item h3',
        '#social-platforms .social-item p',
        '#social-platforms .social-stats span',
        '#social-platforms .social-item .social-btn'
    ],
    'shop.html': [
        '#merchandise h2',
        '#merchandise > .container > p',
        '#merchandise .shop-item h3',
        '#merchandise .shop-item p',
        '#merchandise .shop-item .featured-badge'
    ]
};

let adminEditMode = false;
const ROSTER_STRUCTURE_KEY = '__roster_structure__';
const RESET_RESEND_SECONDS = 30;
const DEFAULT_CLOUD_POLL_MS = 15000;
const CLOUD_RECORD_ID = 'global';
const CLOUD_SOURCE_ID = 'client_' + Math.random().toString(36).slice(2, 10);
let cloudPollTimer = null;
let cloudPushTimer = null;
let cloudPushInFlight = false;
let cloudPullInFlight = false;

function getStorageBridge() {
    if (typeof window === 'undefined') return null;
    const bridge = window.ycgStorage;
    if (!bridge) return null;
    if (typeof bridge.getItem !== 'function') return null;
    if (typeof bridge.setItem !== 'function') return null;
    if (typeof bridge.removeItem !== 'function') return null;
    return bridge;
}

function storageGetItem(key) {
    const bridge = getStorageBridge();
    if (bridge) return bridge.getItem(key);
    return localStorage.getItem(key);
}

function storageSetItem(key, value) {
    const bridge = getStorageBridge();
    if (bridge) return bridge.setItem(key, value);
    localStorage.setItem(key, value);
    return true;
}

function storageRemoveItem(key) {
    const bridge = getStorageBridge();
    if (bridge) return bridge.removeItem(key);
    localStorage.removeItem(key);
    return true;
}

function getCloudSyncConfig() {
    const config = (typeof window !== 'undefined' && window.YCG_SYNC) ? window.YCG_SYNC : null;
    if (!config || config.enabled !== true) return null;

    const url = normalizeText(config.supabaseUrl);
    const anonKey = normalizeText(config.supabaseAnonKey);
    if (!url || !anonKey) return null;

    return {
        supabaseUrl: url.replace(/\/+$/, ''),
        supabaseAnonKey: anonKey,
        pollMs: Number(config.pollMs) > 0 ? Number(config.pollMs) : DEFAULT_CLOUD_POLL_MS
    };
}

function isCloudSyncEnabled() {
    return !!getCloudSyncConfig();
}

function getCloudMeta() {
    const raw = storageGetItem(EDITS_CLOUD_META_KEY);
    if (!raw) return { updatedAt: 0 };
    try {
        const parsed = JSON.parse(raw);
        return {
            updatedAt: Number(parsed.updatedAt) || 0
        };
    } catch (_error) {
        return { updatedAt: 0 };
    }
}

function setCloudMeta(updatedAt) {
    storageSetItem(EDITS_CLOUD_META_KEY, JSON.stringify({
        updatedAt: Number(updatedAt) || Date.now()
    }));
}

function createCloudHeaders(config) {
    return {
        'Content-Type': 'application/json',
        'apikey': config.supabaseAnonKey,
        'Authorization': 'Bearer ' + config.supabaseAnonKey
    };
}

function getCloudRestBase(config) {
    return config.supabaseUrl + '/rest/v1/ycg_content_state';
}

function getEditsHash(raw) {
    return String(raw || '').length + ':' + String(raw || '').slice(0, 120);
}

function tryParseJson(raw, fallback) {
    try {
        return JSON.parse(raw);
    } catch (_error) {
        return fallback;
    }
}

function applyCloudEditsPayload(payload) {
    if (!payload || typeof payload !== 'object') return false;
    if (!payload.edits || typeof payload.edits !== 'object') return false;

    const localRaw = storageGetItem(EDITS_KEY) || '';
    const incomingRaw = JSON.stringify(payload.edits);
    if (getEditsHash(localRaw) === getEditsHash(incomingRaw)) {
        setCloudMeta(payload.updatedAt || Date.now());
        return false;
    }

    storageSetItem(EDITS_KEY, incomingRaw);
    setCloudMeta(payload.updatedAt || Date.now());
    applyPageEdits();
    return true;
}

async function pullCloudEdits() {
    const config = getCloudSyncConfig();
    if (!config || cloudPullInFlight) return false;

    cloudPullInFlight = true;
    try {
        const url = getCloudRestBase(config) + '?id=eq.' + encodeURIComponent(CLOUD_RECORD_ID) + '&select=edits_payload';
        const response = await fetch(url, {
            method: 'GET',
            headers: createCloudHeaders(config)
        });

        if (!response.ok) return false;
        const rows = await response.json();
        if (!Array.isArray(rows) || !rows.length) return false;

        const payload = rows[0] && rows[0].edits_payload ? rows[0].edits_payload : null;
        if (!payload || typeof payload !== 'object') return false;

        const localMeta = getCloudMeta();
        const remoteUpdatedAt = Number(payload.updatedAt) || 0;
        if (remoteUpdatedAt && localMeta.updatedAt && remoteUpdatedAt <= localMeta.updatedAt) return false;

        return applyCloudEditsPayload(payload);
    } catch (_error) {
        return false;
    } finally {
        cloudPullInFlight = false;
    }
}

async function pushCloudEdits() {
    const config = getCloudSyncConfig();
    if (!config || cloudPushInFlight) return false;

    const localRaw = storageGetItem(EDITS_KEY);
    if (!localRaw) return false;

    const edits = tryParseJson(localRaw, null);
    if (!edits || typeof edits !== 'object') return false;

    const updatedAt = Date.now();
    const payload = {
        edits: edits,
        updatedAt: updatedAt,
        source: CLOUD_SOURCE_ID
    };

    cloudPushInFlight = true;
    try {
        const response = await fetch(getCloudRestBase(config), {
            method: 'POST',
            headers: Object.assign(createCloudHeaders(config), {
                'Prefer': 'resolution=merge-duplicates,return=representation'
            }),
            body: JSON.stringify([{
                id: CLOUD_RECORD_ID,
                edits_payload: payload
            }])
        });

        if (!response.ok) return false;
        setCloudMeta(updatedAt);
        return true;
    } catch (_error) {
        return false;
    } finally {
        cloudPushInFlight = false;
    }
}

function scheduleCloudPush() {
    if (!isCloudSyncEnabled()) return;
    clearTimeout(cloudPushTimer);
    cloudPushTimer = setTimeout(function() {
        pushCloudEdits().catch(function() {});
    }, 900);
}

function initCloudSync() {
    const config = getCloudSyncConfig();
    if (!config) return;

    pullCloudEdits().catch(function() {});
    cloudPollTimer = setInterval(function() {
        pullCloudEdits().catch(function() {});
    }, config.pollMs);

    window.addEventListener('focus', function() {
        pullCloudEdits().catch(function() {});
    });
}

function normalizeText(value) {
    return String(value || '').trim();
}

function normalizeIdentity(value) {
    return normalizeText(value).toLowerCase();
}

function basicEmailValid(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function makeUserId() {
    return 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function getEmptyStore() {
    return { version: 2, users: [] };
}

function getStore() {
    const raw = storageGetItem(ACCOUNTS_KEY);
    if (!raw) return getEmptyStore();

    try {
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.users)) return getEmptyStore();
        return parsed;
    } catch (_error) {
        return getEmptyStore();
    }
}

function saveStore(store) {
    storageSetItem(ACCOUNTS_KEY, JSON.stringify(store));
}

function updateUserInStore(userId, updater) {
    const store = getStore();
    const user = store.users.find(function(candidate) {
        return candidate.id === userId;
    });
    if (!user) return null;
    updater(user);
    saveStore(store);
    return user;
}

function getResetCodes() {
    const raw = storageGetItem(RESET_CODES_KEY);
    if (!raw) return {};
    try {
        return JSON.parse(raw);
    } catch (_error) {
        return {};
    }
}

function saveResetCodes(store) {
    storageSetItem(RESET_CODES_KEY, JSON.stringify(store));
}

function setPasswordResetCode(email, userId, code) {
    const resets = getResetCodes();
    resets[normalizeIdentity(email)] = {
        userId: userId,
        code: code,
        expiresAt: Date.now() + 15 * 60 * 1000
    };
    saveResetCodes(resets);
}

function verifyPasswordResetCode(email, code) {
    const resets = getResetCodes();
    const entry = resets[normalizeIdentity(email)];
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        delete resets[normalizeIdentity(email)];
        saveResetCodes(resets);
        return null;
    }
    if (String(entry.code) !== String(code)) return null;
    return entry;
}

function clearPasswordResetCode(email) {
    const resets = getResetCodes();
    delete resets[normalizeIdentity(email)];
    saveResetCodes(resets);
}

function findUserById(id) {
    return getStore().users.find(function(user) {
        return user.id === id;
    }) || null;
}

function findUserByEmail(email) {
    const key = normalizeIdentity(email);
    return getStore().users.find(function(user) {
        return normalizeIdentity(user.email) === key;
    }) || null;
}

function findUserByUsername(username) {
    const key = normalizeIdentity(username);
    return getStore().users.find(function(user) {
        return normalizeIdentity(user.username) === key;
    }) || null;
}

function findUserByIdentity(identity) {
    const key = normalizeIdentity(identity);
    return getStore().users.find(function(user) {
        return normalizeIdentity(user.username) === key || normalizeIdentity(user.email) === key;
    }) || null;
}

function getSession() {
    const raw = storageGetItem(SESSION_KEY);
    if (!raw) {
        const legacy = storageGetItem(LEGACY_SESSION_KEY);
        if (!legacy) return null;

        const user = findUserByUsername(legacy);
        if (!user) return null;
        const migrated = { userId: user.id };
        storageSetItem(SESSION_KEY, JSON.stringify(migrated));
        storageRemoveItem(LEGACY_SESSION_KEY);
        return migrated;
    }

    try {
        const parsed = JSON.parse(raw);
        return parsed && parsed.userId ? parsed : null;
    } catch (_error) {
        return null;
    }
}

function setSession(user) {
    storageSetItem(SESSION_KEY, JSON.stringify({ userId: user.id }));
}

function clearSession() {
    storageRemoveItem(SESSION_KEY);
    storageRemoveItem(LEGACY_SESSION_KEY);
}

function getCurrentUser() {
    const session = getSession();
    if (!session) return null;
    return findUserById(session.userId);
}

function isRootAdmin(user) {
    return !!(user && user.isRootAdmin);
}

function isAdminUser(user) {
    return !!(user && user.isAdmin);
}

function ensureUniqueUsername(baseName) {
    const base = normalizeText(baseName) || 'user';
    let candidate = base;
    let counter = 1;

    while (findUserByUsername(candidate)) {
        counter += 1;
        candidate = base + counter;
    }

    return candidate;
}

function migrateLegacyAccounts() {
    if (storageGetItem(ACCOUNTS_KEY)) return;

    const raw = storageGetItem(LEGACY_ACCOUNTS_KEY);
    if (!raw) return;

    let legacy;
    try {
        legacy = JSON.parse(raw);
    } catch (_error) {
        return;
    }

    const store = getEmptyStore();
    const dedupe = new Set();

    Object.keys(legacy).forEach(function(key) {
        const candidate = legacy[key];
        if (!candidate || !candidate.email || !candidate.username) return;

        const uniqueKey = normalizeIdentity(candidate.email);
        if (dedupe.has(uniqueKey)) return;
        dedupe.add(uniqueKey);

        store.users.push({
            id: makeUserId(),
            username: normalizeText(candidate.username),
            email: normalizeText(candidate.email),
            password: typeof candidate.password === 'string' ? candidate.password : null,
            providers: ['local'],
            isAdmin: normalizeIdentity(candidate.username) === 'admin',
            isRootAdmin: normalizeIdentity(candidate.username) === 'admin',
            createdAt: new Date().toISOString()
        });
    });

    saveStore(store);
    storageRemoveItem(LEGACY_ACCOUNTS_KEY);
}

function seedAdminAccount() {
    const store = getStore();
    const existingRoot = store.users.find(function(user) {
        return user.isRootAdmin;
    });
    if (existingRoot) return;

    const existingAdmin = store.users.find(function(user) {
        return normalizeIdentity(user.username) === 'admin';
    });
    if (existingAdmin) {
        existingAdmin.isAdmin = true;
        existingAdmin.isRootAdmin = true;
        saveStore(store);
        return;
    }

    store.users.push({
        id: makeUserId(),
        username: 'admin',
        email: 'admin@ycg.local',
        password: 'stigma1987',
        providers: ['local'],
        isAdmin: true,
        isRootAdmin: true,
        createdAt: new Date().toISOString()
    });

    saveStore(store);
}

function setAuthMessage(message, type) {
    const messageBox = document.getElementById('authMessage');
    if (!messageBox) return;

    messageBox.className = 'auth-message';
    if (!message) {
        messageBox.textContent = '';
        return;
    }

    messageBox.classList.add(type === 'success' ? 'success' : 'error');
    messageBox.innerHTML = message;
}

function openLoginModal(tab) {
    const modal = document.getElementById('loginModal');
    if (!modal) return;

    modal.style.display = 'block';
    switchAuthTab(tab === 'signup' ? 'signup' : 'signin');
    setAuthMessage('');
}

function closeLoginModal() {
    const modal = document.getElementById('loginModal');
    if (!modal) return;

    modal.style.display = 'none';
    setAuthMessage('');

    const signinForm = document.getElementById('signinForm');
    const signupForm = document.getElementById('signupForm');
    if (signinForm) signinForm.reset();
    if (signupForm) signupForm.reset();
}

function switchAuthTab(tab) {
    const isSignin = tab === 'signin';
    const signinTab = document.getElementById('signinTab');
    const signupTab = document.getElementById('signupTab');
    const signinForm = document.getElementById('signinForm');
    const signupForm = document.getElementById('signupForm');
    if (!signinTab || !signupTab || !signinForm || !signupForm) return;

    signinTab.classList.toggle('active', isSignin);
    signupTab.classList.toggle('active', !isSignin);
    signinForm.classList.toggle('active', isSignin);
    signupForm.classList.toggle('active', !isSignin);
    setAuthMessage('');
}

function handleSignIn(event) {
    event.preventDefault();

    const identityInput = document.getElementById('signinIdentity');
    const passwordInput = document.getElementById('signinPassword');
    if (!identityInput || !passwordInput) return;

    const identity = normalizeText(identityInput.value);
    const password = passwordInput.value;
    const user = findUserByIdentity(identity);

    if (!user) {
        setAuthMessage(
            'No account found for that username/email. <button type="button" class="link-btn" onclick="switchAuthTab(\'signup\')">Create an account</button>.',
            'error'
        );
        return;
    }

    if (user.password !== password) {
        setAuthMessage('Incorrect password. Please try again.', 'error');
        return;
    }

    setSession(user);
    closeLoginModal();
    updateAuthButtons(user);
    showToast('Logged in as ' + user.username + '.', 'success');
}

function handleSignUp(event) {
    event.preventDefault();

    const usernameEl = document.getElementById('signupUsername');
    const emailEl = document.getElementById('signupEmail');
    const passwordEl = document.getElementById('signupPassword');
    const passwordConfirmEl = document.getElementById('signupPasswordConfirm');
    if (!usernameEl || !emailEl || !passwordEl || !passwordConfirmEl) return;

    const username = normalizeText(usernameEl.value);
    const email = normalizeText(emailEl.value);
    const password = passwordEl.value;
    const passwordConfirm = passwordConfirmEl.value;

    if (!username) {
        setAuthMessage('Username is required.', 'error');
        return;
    }

    if (!basicEmailValid(email)) {
        setAuthMessage('Please enter a valid email address.', 'error');
        return;
    }

    if (password.length < 6) {
        setAuthMessage('Password must be at least 6 characters.', 'error');
        return;
    }

    if (password !== passwordConfirm) {
        setAuthMessage('Passwords do not match.', 'error');
        return;
    }

    if (findUserByEmail(email)) {
        setAuthMessage('That email already has an account. Please sign in instead.', 'error');
        return;
    }

    if (findUserByUsername(username)) {
        setAuthMessage('Username is already taken.', 'error');
        return;
    }

    const store = getStore();
    const user = {
        id: makeUserId(),
        username: username,
        email: email,
        password: password,
        providers: ['local'],
        isAdmin: false,
        isRootAdmin: false,
        createdAt: new Date().toISOString()
    };

    store.users.push(user);
    saveStore(store);

    setSession(user);
    closeLoginModal();
    updateAuthButtons(user);
    sendWelcomeEmail(user).catch(function() {});
    showWelcomePopup(user.username);
}

function handleGoogleAuth() {
    openPromptPopup('Google Sign In', 'Google email address', '', function(emailInput) {
        const email = normalizeText(emailInput);
        if (!basicEmailValid(email)) {
            showToast('Please use a valid email address.', 'info');
            return;
        }

        const store = getStore();
        let user = store.users.find(function(candidate) {
            return normalizeIdentity(candidate.email) === normalizeIdentity(email);
        }) || null;

        if (!user) {
            const baseName = email.split('@')[0] || 'googleuser';
            user = {
                id: makeUserId(),
                username: ensureUniqueUsername(baseName),
                email: email,
                password: null,
                providers: ['google'],
                isAdmin: false,
                isRootAdmin: false,
                createdAt: new Date().toISOString()
            };

            store.users.push(user);
            saveStore(store);

            setSession(user);
            closeLoginModal();
            updateAuthButtons(user);
            sendWelcomeEmail(user).catch(function() {});
            showWelcomePopup(user.username);
            return;
        }

        if (!Array.isArray(user.providers)) user.providers = [];
        if (user.providers.indexOf('google') === -1) {
            user.providers.push('google');
            saveStore(store);
        }

        setSession(user);
        closeLoginModal();
        updateAuthButtons(user);
        showToast('Logged in as ' + user.username + ' (Google).', 'success');
    });
}

function getCurrentPageName() {
    const pathPart = (window.location.pathname || '').split('/').pop();
    if (pathPart && pathPart.toLowerCase().endsWith('.html')) return pathPart.toLowerCase();

    const hrefMatch = window.location.href.match(/([^\/\\?#]+\.html)(?:[?#]|$)/i);
    if (hrefMatch && hrefMatch[1]) return hrefMatch[1].toLowerCase();

    return 'ycg.html';
}

function getSavedEdits() {
    const raw = storageGetItem(EDITS_KEY);
    if (!raw) return {};

    try {
        return JSON.parse(raw);
    } catch (_error) {
        return {};
    }
}

function saveEdits(allEdits) {
    storageSetItem(EDITS_KEY, JSON.stringify(allEdits));
}

function getEditableSelectorsForPage() {
    return EDITABLE_CONFIG[getCurrentPageName()] || [];
}

function normalizeRosterSavedText(value) {
    if (typeof value !== 'string') return value;

    let next = value;
    next = next.replace(/Competitive Roster/gi, 'YCG Official Roster');
    next = next.replace(/Competitive Player/gi, 'YCG Official Roster');
    next = next.replace(/Tournament Ready/gi, 'YCG Official Roster');
    next = next.replace(/High Impact/gi, 'YCG Official Roster');
    next = next.replace(/Aggressive Tempo/gi, 'YCG Official Roster');
    next = next.replace(/System Player/gi, 'YCG Official Roster');
    next = next.replace(/Reliable Closer/gi, 'YCG Official Roster');
    next = next.replace(/New Recruit/gi, 'YCG Official Roster');
    return next;
}

function normalizeRosterPageEdits(pageEdits) {
    if (!pageEdits || typeof pageEdits !== 'object') return false;

    let changed = false;

    Object.keys(pageEdits).forEach(function(selector) {
        const entry = pageEdits[selector];

        if (selector === ROSTER_STRUCTURE_KEY && entry && typeof entry === 'object') {
            ['competitiveHtml', 'creativeHtml'].forEach(function(key) {
                if (typeof entry[key] !== 'string') return;
                const normalized = normalizeRosterSavedText(entry[key]);
                if (normalized !== entry[key]) {
                    entry[key] = normalized;
                    changed = true;
                }
            });
            return;
        }

        if (!Array.isArray(entry)) return;
        entry.forEach(function(nodeState) {
            if (!nodeState || typeof nodeState !== 'object') return;
            if (typeof nodeState.html === 'string') {
                const normalized = normalizeRosterSavedText(nodeState.html);
                if (normalized !== nodeState.html) {
                    nodeState.html = normalized;
                    changed = true;
                }
            }
        });
    });

    return changed;
}

function applyPageEdits() {
    const page = getCurrentPageName();
    const allEdits = getSavedEdits();
    const pageEdits = allEdits[page];
    if (!pageEdits) return;

    if (page === 'roster.html' && normalizeRosterPageEdits(pageEdits)) {
        allEdits[page] = pageEdits;
        saveEdits(allEdits);
        scheduleCloudPush();
    }

    if (page === 'roster.html') {
        const rosterStructure = pageEdits[ROSTER_STRUCTURE_KEY];
        if (rosterStructure) {
            const comp = document.getElementById('competitiveRoster');
            const creative = document.getElementById('creativeRoster');
            if (comp && typeof rosterStructure.competitiveHtml === 'string') {
                comp.innerHTML = rosterStructure.competitiveHtml;
            }
            if (creative && typeof rosterStructure.creativeHtml === 'string') {
                creative.innerHTML = rosterStructure.creativeHtml;
            }
        }
    }

    getEditableSelectorsForPage().forEach(function(selector) {
        const savedNodes = pageEdits[selector];
        if (!Array.isArray(savedNodes)) return;

        const domNodes = document.querySelectorAll(selector);
        domNodes.forEach(function(node, index) {
            const saved = savedNodes[index];
            if (!saved) return;

            if (typeof saved.html === 'string') {
                node.innerHTML = saved.html;
            }

            if (node.tagName === 'A' && typeof saved.href === 'string') {
                node.setAttribute('href', saved.href);
            }

            if (typeof saved.style === 'string') {
                node.setAttribute('style', saved.style);
            }
        });
    });
}

function savePageEdits() {
    const selectors = getEditableSelectorsForPage();
    if (!selectors.length) return;

    const page = getCurrentPageName();
    const allEdits = getSavedEdits();
    const pageEdits = {};

    selectors.forEach(function(selector) {
        pageEdits[selector] = Array.from(document.querySelectorAll(selector)).map(function(node) {
            return {
                html: node.innerHTML,
                href: node.tagName === 'A' ? node.getAttribute('href') : null,
                style: node.getAttribute('style')
            };
        });
    });

    if (page === 'roster.html') {
        const comp = document.getElementById('competitiveRoster');
        const creative = document.getElementById('creativeRoster');
        pageEdits[ROSTER_STRUCTURE_KEY] = {
            competitiveHtml: comp ? comp.innerHTML : '',
            creativeHtml: creative ? creative.innerHTML : ''
        };
    }

    allEdits[page] = pageEdits;
    saveEdits(allEdits);
    scheduleCloudPush();
}

function getRosterGridId(type) {
    return type === 'creative' ? 'creativeRoster' : 'competitiveRoster';
}

function buildRosterCardTemplate(type, slotNumber) {
    if (type === 'creative') {
        return (
            '<div class="player-card">' +
                '<div class="player-info">' +
                    '<h3>Creative Slot ' + slotNumber + '</h3>' +
                    '<div class="player-role">YCG Official Roster</div>' +
                    '<div class="player-tagline">YCG Official Roster</div>' +
                    '<p>Upcoming creative talent being evaluated for consistency and mechanics.</p>' +
                    '<div class="player-stats single-stat">' +
                        '<div class="stat">' +
                            '<div class="stat-label">Wagers</div>' +
                            '<div class="stat-value">Open</div>' +
                        '</div>' +
                    '</div>' +
                    '<a href="https://fortnitetracker.com/" target="_blank" class="tracker-link">View Fortnite Tracker</a>' +
                '</div>' +
            '</div>'
        );
    }

    return (
        '<div class="player-card">' +
            '<div class="player-info">' +
                '<h3>Core Slot ' + slotNumber + '</h3>' +
                '<div class="player-role">YCG Official Roster</div>' +
                '<div class="player-tagline">YCG Official Roster</div>' +
                '<p>Added for tryouts and performance tracking across scrims and tournaments.</p>' +
                '<div class="player-stats">' +
                    '<div class="stat">' +
                        '<div class="stat-label">PR</div>' +
                        '<div class="stat-value">2000+</div>' +
                    '</div>' +
                    '<div class="stat">' +
                        '<div class="stat-label">Earned</div>' +
                        '<div class="stat-value">TBD</div>' +
                    '</div>' +
                '</div>' +
                '<a href="https://fortnitetracker.com/" target="_blank" class="tracker-link">View Fortnite Tracker</a>' +
            '</div>' +
        '</div>'
    );
}

function addRosterCard(type) {
    if (!adminEditMode || getCurrentPageName() !== 'roster.html') return;
    const grid = document.getElementById(getRosterGridId(type));
    if (!grid) return;

    const slotNumber = grid.querySelectorAll('.player-card').length + 1;
    grid.insertAdjacentHTML('beforeend', buildRosterCardTemplate(type, slotNumber));
    setEditableState(true);
    refreshRosterCardActionButtons();
    showToast('Added a ' + (type === 'creative' ? 'creative' : 'competitive') + ' roster slot.', 'success');
}

function removeRosterCard(type) {
    if (!adminEditMode || getCurrentPageName() !== 'roster.html') return;
    const grid = document.getElementById(getRosterGridId(type));
    if (!grid) return;

    const cards = grid.querySelectorAll('.player-card');
    if (cards.length <= 1) {
        showToast('At least one card must remain in each roster.', 'info');
        return;
    }

    cards[cards.length - 1].remove();
    refreshRosterCardActionButtons();
    showToast('Removed last ' + (type === 'creative' ? 'creative' : 'competitive') + ' roster slot.', 'info');
}

function ensureRosterEditorControls() {
    if (getCurrentPageName() !== 'roster.html') return null;

    let controls = document.getElementById('rosterEditorControls');
    if (controls) return controls;

    const toggle = document.querySelector('#roster .roster-toggle');
    if (!toggle || !toggle.parentNode) return null;

    controls = document.createElement('div');
    controls.id = 'rosterEditorControls';
    controls.className = 'roster-editor-controls';
    controls.innerHTML =
        '<div class="roster-editor-group">' +
            '<span>Add Competitive</span>' +
            '<button type="button" class="roster-edit-btn" data-roster-action="add" data-roster-type="competitive">+</button>' +
        '</div>' +
        '<div class="roster-editor-group">' +
            '<span>Add Creative</span>' +
            '<button type="button" class="roster-edit-btn" data-roster-action="add" data-roster-type="creative">+</button>' +
        '</div>';

    controls.querySelectorAll('.roster-edit-btn').forEach(function(button) {
        button.addEventListener('click', function() {
            const action = button.getAttribute('data-roster-action');
            const type = button.getAttribute('data-roster-type');
            if (action === 'add') addRosterCard(type);
        });
    });

    toggle.insertAdjacentElement('afterend', controls);
    return controls;
}

function setRosterEditorControlsVisible(visible) {
    if (getCurrentPageName() !== 'roster.html') return;
    const controls = ensureRosterEditorControls();
    if (!controls) return;
    controls.style.display = visible ? 'flex' : 'none';
    refreshRosterCardActionButtons();
}

function clearRosterCardActionButtons() {
    document.querySelectorAll('#roster .roster-remove-btn, #roster .roster-bg-btn').forEach(function(button) {
        button.remove();
    });
}

function editRosterCardBackground(card) {
    if (!card) return;

    openRosterBannerEditor(card);
}

function drawBannerImageToCanvas(ctx, image, width, height, scalePercent, rotateDeg, offsetXPercent, offsetYPercent) {
    ctx.clearRect(0, 0, width, height);
    if (!image) return;

    const baseScale = Math.max(width / image.width, height / image.height);
    const finalScale = baseScale * (Number(scalePercent || 100) / 100);
    const drawWidth = image.width * finalScale;
    const drawHeight = image.height * finalScale;
    const offsetX = (Number(offsetXPercent || 0) / 100) * (drawWidth / 2);
    const offsetY = (Number(offsetYPercent || 0) / 100) * (drawHeight / 2);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate((Number(rotateDeg || 0) * Math.PI) / 180);
    ctx.drawImage(image, -drawWidth / 2 + offsetX, -drawHeight / 2 + offsetY, drawWidth, drawHeight);
    ctx.restore();
}

function buildPanelBackgroundImage(url) {
    const safeUrl = String(url || '').replace(/"/g, '\\"');
    return 'url("' + safeUrl + '")';
}

function openRosterBannerEditor(card) {
    const modal = openAppModal(
        'rosterBannerEditorModal',
        'Panel Banner Editor',
        '<div class="banner-editor">' +
            '<div class="banner-editor-controls">' +
                '<label class="banner-editor-label">Upload image</label>' +
                '<input id="bannerEditorFile" type="file" accept="image/*">' +
                '<label class="banner-editor-label">Or load from URL</label>' +
                '<div class="banner-editor-url-row">' +
                    '<input id="bannerEditorUrl" type="url" placeholder="https://example.com/image.jpg">' +
                    '<button id="bannerEditorLoadUrl" type="button" class="settings-save-btn">Load</button>' +
                '</div>' +
                '<label class="banner-editor-label">Resize</label>' +
                '<input id="bannerEditorScale" type="range" min="50" max="250" value="100">' +
                '<div id="bannerEditorScaleValue" class="banner-editor-value">100%</div>' +
                '<label class="banner-editor-label">Horizontal position</label>' +
                '<input id="bannerEditorOffsetX" type="range" min="-100" max="100" value="0">' +
                '<div id="bannerEditorOffsetXValue" class="banner-editor-value">0%</div>' +
                '<label class="banner-editor-label">Vertical position</label>' +
                '<input id="bannerEditorOffsetY" type="range" min="-100" max="100" value="0">' +
                '<div id="bannerEditorOffsetYValue" class="banner-editor-value">0%</div>' +
                '<label class="banner-editor-label">Rotation</label>' +
                '<input id="bannerEditorRotate" type="range" min="-180" max="180" value="0">' +
                '<div id="bannerEditorRotateValue" class="banner-editor-value">0 deg</div>' +
                '<div class="banner-editor-actions">' +
                    '<button id="bannerEditorReset" type="button" class="settings-close-btn">Reset Background</button>' +
                    '<button id="bannerEditorCancel" type="button" class="settings-close-btn">Cancel</button>' +
                    '<button id="bannerEditorSave" type="button" class="settings-save-btn">Confirm</button>' +
                '</div>' +
            '</div>' +
            '<div class="banner-editor-preview-wrap">' +
                '<div id="bannerEditorPanelPreview" class="banner-editor-panel-preview"></div>' +
                '<canvas id="bannerEditorCanvas" width="460" height="260"></canvas>' +
            '</div>' +
        '</div>'
    );

    const overlay = document.getElementById('rosterBannerEditorModal');
    if (!overlay) return;

    const fileInput = modal.querySelector('#bannerEditorFile');
    const urlInput = modal.querySelector('#bannerEditorUrl');
    const loadUrlBtn = modal.querySelector('#bannerEditorLoadUrl');
    const scaleInput = modal.querySelector('#bannerEditorScale');
    const offsetXInput = modal.querySelector('#bannerEditorOffsetX');
    const offsetYInput = modal.querySelector('#bannerEditorOffsetY');
    const rotateInput = modal.querySelector('#bannerEditorRotate');
    const scaleValue = modal.querySelector('#bannerEditorScaleValue');
    const offsetXValue = modal.querySelector('#bannerEditorOffsetXValue');
    const offsetYValue = modal.querySelector('#bannerEditorOffsetYValue');
    const rotateValue = modal.querySelector('#bannerEditorRotateValue');
    const panelPreview = modal.querySelector('#bannerEditorPanelPreview');
    const canvas = modal.querySelector('#bannerEditorCanvas');
    const resetBtn = modal.querySelector('#bannerEditorReset');
    const cancelBtn = modal.querySelector('#bannerEditorCancel');
    const saveBtn = modal.querySelector('#bannerEditorSave');
    if (!canvas || !panelPreview) return;

    const ctx = canvas.getContext('2d');
    const state = {
        image: null,
        scale: 100,
        offsetX: 0,
        offsetY: 0,
        rotate: 0
    };
    const previewCard = card.cloneNode(true);
    previewCard.classList.remove('admin-editing');
    previewCard.querySelectorAll('.roster-bg-btn, .roster-remove-btn').forEach(function(button) {
        button.remove();
    });
    panelPreview.innerHTML = '';
    panelPreview.appendChild(previewCard);

    const close = function() {
        overlay.classList.remove('open');
        setTimeout(function() { overlay.remove(); }, 180);
    };

    const render = function() {
        ctx.fillStyle = '#121212';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        drawBannerImageToCanvas(ctx, state.image, canvas.width, canvas.height, state.scale, state.rotate, state.offsetX, state.offsetY);
        if (!state.image) {
            previewCard.style.removeProperty('background');
            previewCard.style.removeProperty('background-image');
            previewCard.style.removeProperty('background-size');
            previewCard.style.removeProperty('background-position');
            return;
        }
        const previewOutput = canvas.toDataURL('image/jpeg', 0.86);
        previewCard.style.backgroundImage = buildPanelBackgroundImage(previewOutput);
        previewCard.style.backgroundSize = 'cover';
        previewCard.style.backgroundPosition = 'center';
    };

    const loadImageSource = function(src) {
        const next = normalizeText(src);
        if (!next) return;

        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.onload = function() {
            state.image = image;
            render();
        };
        image.onerror = function() {
            showToast('Unable to load that image.', 'info');
        };
        image.src = next;
    };

    render();

    const currentBackground = card.style.backgroundImage || '';
    const currentMatch = currentBackground.match(/url\("([^"]+)"\)|url\('([^']+)'\)|url\(([^)]+)\)/i);
    const currentUrl = currentMatch ? (currentMatch[1] || currentMatch[2] || currentMatch[3] || '').replace(/^["']|["']$/g, '') : '';
    if (currentUrl) {
        urlInput.value = currentUrl;
        loadImageSource(currentUrl);
    }

    fileInput.addEventListener('change', function(event) {
        const file = event.target.files && event.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = function(loadEvent) {
            loadImageSource(loadEvent.target.result);
        };
        reader.readAsDataURL(file);
    });

    loadUrlBtn.addEventListener('click', function() {
        loadImageSource(urlInput.value);
    });

    scaleInput.addEventListener('input', function() {
        state.scale = Number(scaleInput.value);
        scaleValue.textContent = state.scale + '%';
        render();
    });

    offsetXInput.addEventListener('input', function() {
        state.offsetX = Number(offsetXInput.value);
        offsetXValue.textContent = state.offsetX + '%';
        render();
    });

    offsetYInput.addEventListener('input', function() {
        state.offsetY = Number(offsetYInput.value);
        offsetYValue.textContent = state.offsetY + '%';
        render();
    });

    rotateInput.addEventListener('input', function() {
        state.rotate = Number(rotateInput.value);
        rotateValue.textContent = state.rotate + ' deg';
        render();
    });

    resetBtn.addEventListener('click', function() {
        openConfirmPopup('Reset Banner', 'Remove this roster banner background?', function() {
            card.style.removeProperty('background');
            card.style.removeProperty('background-image');
            card.style.removeProperty('background-size');
            card.style.removeProperty('background-position');
            close();
        });
    });

    cancelBtn.addEventListener('click', close);

    saveBtn.addEventListener('click', function() {
        if (!state.image) {
            showToast('Upload or load an image first.', 'info');
            return;
        }

        const exportCanvas = document.createElement('canvas');
        exportCanvas.width = 1200;
        exportCanvas.height = 700;
        const exportCtx = exportCanvas.getContext('2d');
        drawBannerImageToCanvas(exportCtx, state.image, exportCanvas.width, exportCanvas.height, state.scale, state.rotate, state.offsetX, state.offsetY);

        try {
            const output = exportCanvas.toDataURL('image/jpeg', 0.9);
            card.style.backgroundImage = buildPanelBackgroundImage(output);
            card.style.backgroundSize = 'cover';
            card.style.backgroundPosition = 'center';
            close();
        } catch (_error) {
            showToast('That URL blocks editing export. Upload file instead.', 'info');
        }
    });
}

function refreshRosterCardActionButtons() {
    if (getCurrentPageName() !== 'roster.html') return;
    clearRosterCardActionButtons();
    if (!adminEditMode) return;

    ['competitive', 'creative'].forEach(function(type) {
        const grid = document.getElementById(getRosterGridId(type));
        if (!grid) return;
        const cards = grid.querySelectorAll('.player-card');

        cards.forEach(function(card) {
            const bgBtn = document.createElement('button');
            bgBtn.type = 'button';
            bgBtn.className = 'roster-bg-btn';
            bgBtn.textContent = 'Panel';
            bgBtn.title = 'Edit full panel background';
            bgBtn.addEventListener('click', function(event) {
                event.preventDefault();
                event.stopPropagation();
                editRosterCardBackground(card);
            });
            card.appendChild(bgBtn);
        });

        if (cards.length <= 1) return;

        const lastCard = cards[cards.length - 1];
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'roster-remove-btn';
        removeBtn.textContent = '-';
        removeBtn.title = 'Remove last ' + type + ' profile';
        removeBtn.addEventListener('click', function(event) {
            event.preventDefault();
            event.stopPropagation();
            removeRosterCard(type);
        });
        lastCard.appendChild(removeBtn);
    });
}

function setEditableState(enabled) {
    const selectors = getEditableSelectorsForPage();
    const uniqueNodes = new Set();

    selectors.forEach(function(selector) {
        document.querySelectorAll(selector).forEach(function(node) {
            uniqueNodes.add(node);
        });
    });

    uniqueNodes.forEach(function(node) {
        const isBackgroundBlock = node.classList.contains('player-image') || node.classList.contains('player-card');
        node.contentEditable = enabled && !isBackgroundBlock ? 'true' : 'false';
        node.spellcheck = enabled;
        node.classList.toggle('admin-editing', enabled);
    });
}

function setAdminEditMode(enabled) {
    const user = getCurrentUser();
    if (!isAdminUser(user)) return;

    const nextMode = !!enabled;
    const button = document.getElementById('adminEditBtn');

    if (!nextMode) {
        savePageEdits();
        setEditableState(false);
        adminEditMode = false;
        setRosterEditorControlsVisible(false);
        if (button) {
            button.textContent = 'Edit';
            button.classList.remove('active');
        }
        showToast('Page changes saved.', 'success');
        return;
    }

    setEditableState(true);
    adminEditMode = true;
    setRosterEditorControlsVisible(true);
    if (button) {
        button.textContent = 'Save';
        button.classList.add('active');
    }
    showToast('Edit mode enabled. Click text to edit.', 'info');
}

function handleAdminEditableLinkClick(event) {
    if (!adminEditMode) return;

    const link = event.target.closest('a.admin-editing');
    if (!link) return;

    event.preventDefault();
    const current = link.getAttribute('href') || '';
    openPromptPopup('Edit Link URL', 'Enter new URL', current, function(next) {
        link.setAttribute('href', normalizeText(next));
    });
}

function handleRosterBannerClick(event) {
    if (!adminEditMode) return;
    if (getCurrentPageName() !== 'roster.html') return;

    if (event.target.closest('.roster-bg-btn, .roster-remove-btn')) return;
    if (event.target.closest('[contenteditable="true"], a.admin-editing')) return;

    const card = event.target.closest('.player-card.admin-editing');
    if (!card) return;

    event.preventDefault();
    openRosterBannerEditor(card);
}

function getToastContainer() {
    let container = document.getElementById('authToastWrap');
    if (container) return container;

    container = document.createElement('div');
    container.id = 'authToastWrap';
    container.className = 'auth-toast-wrap';
    document.body.appendChild(container);
    return container;
}

function showToast(message, type) {
    const container = getToastContainer();
    const toast = document.createElement('div');
    toast.className = 'auth-toast ' + (type || 'info');
    toast.textContent = message;
    container.appendChild(toast);

    requestAnimationFrame(function() {
        toast.classList.add('show');
    });

    setTimeout(function() {
        toast.classList.remove('show');
        setTimeout(function() {
            toast.remove();
        }, 220);
    }, 2600);
}

function showWelcomePopup(username) {
    const old = document.getElementById('welcomePopupBackdrop');
    if (old) old.remove();

    const backdrop = document.createElement('div');
    backdrop.id = 'welcomePopupBackdrop';
    backdrop.className = 'welcome-popup-backdrop';

    const box = document.createElement('div');
    box.className = 'welcome-popup';
    box.innerHTML =
        '<h3>Welcome to YCG, ' + escapeHtml(username) + '!</h3>' +
        '<p>Thanks for creating your account. You are now signed in and ready to explore everything.</p>' +
        '<button type="button">Start Exploring</button>';

    const close = function() {
        backdrop.remove();
    };

    box.querySelector('button').addEventListener('click', close);
    backdrop.addEventListener('click', function(event) {
        if (event.target === backdrop) close();
    });

    backdrop.appendChild(box);
    document.body.appendChild(backdrop);
}

async function sendWelcomeEmail(user) {
    const payload = {
        toEmail: user.email,
        username: user.username,
        subject: 'Welcome to YCG Esports',
        template: 'welcome_v1'
    };

    try {
        const response = await fetch('/api/email/welcome', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!response.ok) throw new Error('email-failed');
        showToast('Welcome email sent to ' + user.email + '.', 'success');
    } catch (_error) {
        const raw = storageGetItem(EMAIL_LOG_KEY);
        const log = raw ? JSON.parse(raw) : [];
        log.push({
            toEmail: user.email,
            username: user.username,
            queuedAt: new Date().toISOString()
        });
        storageSetItem(EMAIL_LOG_KEY, JSON.stringify(log));
        showToast('Account created. Email queued (connect backend endpoint).', 'info');
    }
}

async function sendPasswordResetEmail(user, code) {
    const payload = {
        toEmail: user.email,
        username: user.username,
        code: code,
        subject: 'YCG Password Reset Code',
        template: 'password_reset_v1'
    };

    try {
        const response = await fetch('/api/email/password-reset', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!response.ok) throw new Error('reset-email-failed');
        showToast('Reset code sent to ' + user.email + '.', 'success');
    } catch (_error) {
        const raw = storageGetItem(EMAIL_LOG_KEY);
        const log = raw ? JSON.parse(raw) : [];
        log.push({
            toEmail: user.email,
            username: user.username,
            code: code,
            type: 'password_reset',
            queuedAt: new Date().toISOString()
        });
        storageSetItem(EMAIL_LOG_KEY, JSON.stringify(log));
        showToast('Reset email queued (connect backend endpoint).', 'info');
    }
}

function openAppModal(id, title, contentHtml) {
    const old = document.getElementById(id);
    if (old) old.remove();

    const backdrop = document.createElement('div');
    backdrop.className = 'app-modal-backdrop';
    backdrop.id = id;

    const modal = document.createElement('div');
    modal.className = 'app-modal';
    modal.innerHTML =
        '<div class="app-modal-header">' +
        '<h3>' + escapeHtml(title) + '</h3>' +
        '<button type="button" class="app-modal-close" aria-label="Close">x</button>' +
        '</div>' +
        '<div class="app-modal-body">' + contentHtml + '</div>';

    const close = function() {
        backdrop.classList.remove('open');
        setTimeout(function() {
            backdrop.remove();
        }, 180);
    };

    modal.querySelector('.app-modal-close').addEventListener('click', close);
    backdrop.addEventListener('click', function(event) {
        if (event.target === backdrop) close();
    });

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    requestAnimationFrame(function() {
        backdrop.classList.add('open');
    });
    return modal;
}

function openConfirmPopup(title, message, onConfirm) {
    const modal = openAppModal(
        'confirmActionModal',
        title,
        '<p>' + escapeHtml(message) + '</p>' +
        '<div class="settings-actions">' +
        '<button type="button" id="confirmYesBtn" class="settings-save-btn">Confirm</button>' +
        '<button type="button" id="confirmNoBtn" class="settings-close-btn">Cancel</button>' +
        '</div>'
    );

    const overlay = document.getElementById('confirmActionModal');
    const close = function() {
        if (!overlay) return;
        overlay.classList.remove('open');
        setTimeout(function() { overlay.remove(); }, 180);
    };

    modal.querySelector('#confirmYesBtn').addEventListener('click', function() {
        close();
        onConfirm();
    });
    modal.querySelector('#confirmNoBtn').addEventListener('click', close);
}

function openPromptPopup(title, label, currentValue, onSubmit) {
    const modal = openAppModal(
        'promptActionModal',
        title,
        '<form id="promptPopupForm" class="settings-form">' +
        '<label>' + escapeHtml(label) + '</label>' +
        '<input id="promptPopupInput" type="text" value="' + escapeHtml(currentValue || '') + '" required>' +
        '<div class="settings-actions">' +
        '<button type="submit" class="settings-save-btn">Save</button>' +
        '<button type="button" id="promptCancelBtn" class="settings-close-btn">Cancel</button>' +
        '</div>' +
        '</form>'
    );

    const overlay = document.getElementById('promptActionModal');
    const close = function() {
        if (!overlay) return;
        overlay.classList.remove('open');
        setTimeout(function() { overlay.remove(); }, 180);
    };

    modal.querySelector('#promptPopupForm').addEventListener('submit', function(event) {
        event.preventDefault();
        const value = normalizeText(modal.querySelector('#promptPopupInput').value);
        close();
        onSubmit(value);
    });
    modal.querySelector('#promptCancelBtn').addEventListener('click', close);
}

function performDeleteCurrentAccount() {
    const user = getCurrentUser();
    if (!user) return;

    if (user.isRootAdmin) {
        showToast('Root admin account cannot be deleted.', 'info');
        return;
    }

    const store = getStore();
    store.users = store.users.filter(function(candidate) {
        return candidate.id !== user.id;
    });
    saveStore(store);

    clearSession();
    adminEditMode = false;
    setEditableState(false);
    setRosterEditorControlsVisible(false);
    updateAuthButtons(null);
    closeSettingsHub();
    showToast('Account deleted.', 'info');
}

function deleteCurrentAccount() {
    const confirmPanel = document.getElementById('settingsDeleteConfirm');
    if (confirmPanel) {
        confirmPanel.classList.add('open');
        return;
    }

    openConfirmPopup('Warning', 'Delete your account permanently? This action cannot be undone.', function() {
        performDeleteCurrentAccount();
    });
}

function openAccountSettings() {
    const user = getCurrentUser();
    if (!user) return;
    openSettingsHub('account');
}

function getBilling(user) {
    return user && user.billing ? user.billing : {
        fullName: '',
        billingEmail: '',
        phone: '',
        addressLine1: '',
        addressLine2: '',
        city: '',
        stateRegion: '',
        country: '',
        postalCode: '',
        cardLast4: '',
        expMonth: '',
        expYear: '',
        zip: ''
    };
}

function openBillingSettings() {
    const user = getCurrentUser();
    if (!user) return;
    openSettingsHub('billing');
}

function closeSettingsHub() {
    const hub = document.getElementById('settingsHub');
    if (!hub) return;
    hub.classList.remove('open');
    setTimeout(function() {
        hub.remove();
    }, 220);
}

function switchSettingsTab(tab) {
    const accountPanel = document.getElementById('settingsAccountPanel');
    const billingPanel = document.getElementById('settingsBillingPanel');
    const accountTab = document.getElementById('settingsTabAccount');
    const billingTab = document.getElementById('settingsTabBilling');
    if (!accountPanel || !billingPanel || !accountTab || !billingTab) return;

    const showAccount = tab !== 'billing';
    accountPanel.classList.toggle('active', showAccount);
    billingPanel.classList.toggle('active', !showAccount);
    accountTab.classList.toggle('active', showAccount);
    billingTab.classList.toggle('active', !showAccount);
}

function openSettingsHub(initialTab) {
    const user = getCurrentUser();
    if (!user) return;
    closeSettingsHub();

    const billing = getBilling(user);
    const hub = document.createElement('section');
    hub.id = 'settingsHub';
    hub.className = 'settings-hub';
    hub.innerHTML =
        '<div class="settings-shell">' +
            '<aside class="settings-sidebar">' +
                '<h3>Settings</h3>' +
                '<button id="settingsTabAccount" class="settings-nav-btn active" type="button">Account</button>' +
                '<button id="settingsTabBilling" class="settings-nav-btn" type="button">Billing</button>' +
                '<button id="settingsCloseBtn" class="settings-close-btn" type="button">Close</button>' +
                '<div class="settings-sidebar-spacer"></div>' +
                '<button id="settingsDeleteBtnSide" class="danger-btn settings-side-delete" type="button">Delete Account</button>' +
                '<div id="settingsDeleteConfirm" class="settings-delete-confirm">' +
                    '<p>Delete account permanently?</p>' +
                    '<div class="settings-delete-actions">' +
                        '<button id="settingsDeleteConfirmYes" type="button" class="danger-btn settings-delete-yes">Yes, Delete</button>' +
                        '<button id="settingsDeleteConfirmNo" type="button" class="settings-close-btn settings-delete-no">Cancel</button>' +
                    '</div>' +
                '</div>' +
            '</aside>' +
            '<div class="settings-content">' +
                '<div class="settings-panels">' +
                '<div id="settingsAccountPanel" class="settings-panel active">' +
                    '<h2>Account Settings</h2>' +
                    '<p>Update your profile details and password.</p>' +
                    '<form id="accountSettingsForm" class="settings-form">' +
                        '<label>Username</label>' +
                        '<input id="settingsUsername" type="text" value="' + escapeHtml(user.username) + '" required>' +
                        '<label>Email</label>' +
                        '<input id="settingsEmail" class="readonly-input" type="email" value="' + escapeHtml(user.email) + '" readonly>' +
                        '<small class="field-note">Email is locked for account security.</small>' +
                        '<label>Old Password</label>' +
                        '<input id="settingsOldPassword" type="password" placeholder="Current password">' +
                        '<label>New Password</label>' +
                        '<input id="settingsPassword" type="password" placeholder="New password">' +
                        '<label>Confirm New Password</label>' +
                        '<input id="settingsPasswordConfirm" type="password" placeholder="Confirm new password">' +
                        '<div class="settings-actions">' +
                            '<button type="submit" class="settings-save-btn">Save Account</button>' +
                        '</div>' +
                    '</form>' +
                '</div>' +
                '<div id="settingsBillingPanel" class="settings-panel">' +
                    '<h2>Billing Settings</h2>' +
                    '<p>Save payment info to buy items from the store.</p>' +
                    '<form id="billingSettingsForm" class="settings-form billing-form">' +
                        '<div class="billing-section">' +
                        '<h4>Contact</h4>' +
                        '<div class="billing-grid">' +
                        '<div class="field-group span-2"><label>Cardholder Name</label><input id="billingName" type="text" value="' + escapeHtml(billing.fullName || '') + '" autocomplete="cc-name" required></div>' +
                        '<div class="field-group"><label>Billing Email</label><input id="billingEmail" type="email" value="' + escapeHtml(billing.billingEmail || user.email || '') + '" autocomplete="email" required></div>' +
                        '<div class="field-group"><label>Phone Number (optional)</label><input id="billingPhone" type="tel" value="' + escapeHtml(billing.phone || '') + '" autocomplete="tel"></div>' +
                        '</div>' +
                        '</div>' +
                        '<div class="billing-section">' +
                        '<h4>Billing Address</h4>' +
                        '<div class="billing-grid">' +
                        '<div class="field-group span-2"><label>Address Line 1</label><input id="billingAddress1" type="text" value="' + escapeHtml(billing.addressLine1 || '') + '" autocomplete="address-line1" required></div>' +
                        '<div class="field-group span-2"><label>Address Line 2 (optional)</label><input id="billingAddress2" type="text" value="' + escapeHtml(billing.addressLine2 || '') + '" autocomplete="address-line2"></div>' +
                        '<div class="field-group"><label>City</label><input id="billingCity" type="text" value="' + escapeHtml(billing.city || '') + '" autocomplete="address-level2" required></div>' +
                        '<div class="field-group"><label>State / Region</label><input id="billingState" type="text" value="' + escapeHtml(billing.stateRegion || '') + '" autocomplete="address-level1" required></div>' +
                        '<div class="field-group"><label>Country</label><input id="billingCountry" type="text" value="' + escapeHtml(billing.country || '') + '" autocomplete="country-name" required></div>' +
                        '<div class="field-group"><label>ZIP / Postal Code</label><input id="billingZip" type="text" value="' + escapeHtml(billing.postalCode || billing.zip || '') + '" autocomplete="postal-code" required></div>' +
                        '</div>' +
                        '</div>' +
                        '<div class="billing-section">' +
                        '<h4>Payment Method</h4>' +
                        '<div class="billing-grid">' +
                        '<div class="field-group span-2"><label>Card Number</label><input id="billingCardNumber" type="text" maxlength="19" placeholder="4111 1111 1111 1111" autocomplete="cc-number" required></div>' +
                        '<div class="field-group"><label>Expiry Month</label><input id="billingExpMonth" type="text" maxlength="2" value="' + escapeHtml(billing.expMonth || '') + '" placeholder="MM" autocomplete="cc-exp-month" required></div>' +
                        '<div class="field-group"><label>Expiry Year</label><input id="billingExpYear" type="text" maxlength="4" value="' + escapeHtml(billing.expYear || '') + '" placeholder="YYYY" autocomplete="cc-exp-year" required></div>' +
                        '</div>' +
                        '</div>' +
                        '<p class="billing-note">' + (billing.cardLast4 ? 'Saved card ending in ' + escapeHtml(billing.cardLast4) + '.' : 'No saved card yet.') + '</p>' +
                        '<div class="settings-actions">' +
                            '<button type="submit" class="settings-save-btn">Save Billing</button>' +
                        '</div>' +
                    '</form>' +
                '</div>' +
                '</div>' +
            '</div>' +
        '</div>';

    document.body.appendChild(hub);
    requestAnimationFrame(function() {
        hub.classList.add('open');
    });
    hub.querySelector('#settingsCloseBtn').addEventListener('click', closeSettingsHub);
    hub.querySelector('#settingsTabAccount').addEventListener('click', function() { switchSettingsTab('account'); });
    hub.querySelector('#settingsTabBilling').addEventListener('click', function() { switchSettingsTab('billing'); });
    hub.querySelector('#settingsDeleteBtnSide').addEventListener('click', function() {
        deleteCurrentAccount();
    });
    hub.querySelector('#settingsDeleteConfirmYes').addEventListener('click', function() {
        performDeleteCurrentAccount();
    });
    hub.querySelector('#settingsDeleteConfirmNo').addEventListener('click', function() {
        const panel = hub.querySelector('#settingsDeleteConfirm');
        if (panel) panel.classList.remove('open');
    });
    hub.querySelector('#accountSettingsForm').addEventListener('submit', handleAccountSettingsSave);
    hub.querySelector('#billingSettingsForm').addEventListener('submit', handleBillingSettingsSave);

    switchSettingsTab(initialTab === 'billing' ? 'billing' : 'account');
}

function handleAccountSettingsSave(event) {
    event.preventDefault();
    const user = getCurrentUser();
    if (!user) return;

    const username = normalizeText(document.getElementById('settingsUsername').value);
    const oldPassword = document.getElementById('settingsOldPassword').value;
    const newPassword = document.getElementById('settingsPassword').value;
    const confirmPassword = document.getElementById('settingsPasswordConfirm').value;

    if (!username) {
        showToast('Username is required.', 'info');
        return;
    }
    const otherWithUsername = findUserByUsername(username);
    if (otherWithUsername && otherWithUsername.id !== user.id) {
        showToast('Username is already taken.', 'info');
        return;
    }

    const passwordFieldsUsed = !!(oldPassword || newPassword || confirmPassword);
    if (passwordFieldsUsed) {
        if (!oldPassword || !newPassword || !confirmPassword) {
            showToast('For password changes, fill old/new/confirm fields.', 'info');
            return;
        }
        if (!user.password) {
            showToast('This account has no local password. Use Forgot Password.', 'info');
            return;
        }
        if (user.password !== oldPassword) {
            showToast('Old password is incorrect.', 'info');
            return;
        }
        if (newPassword.length < 6) {
            showToast('New password must be at least 6 characters.', 'info');
            return;
        }
        if (newPassword !== confirmPassword) {
            showToast('New passwords do not match.', 'info');
            return;
        }
    }

    const updated = updateUserInStore(user.id, function(target) {
        target.username = username;
        if (passwordFieldsUsed) {
            target.password = newPassword;
            if (!Array.isArray(target.providers)) target.providers = [];
            if (target.providers.indexOf('local') === -1) target.providers.push('local');
        }
    });
    if (!updated) return;

    setSession(updated);
    updateAuthButtons(updated);
    showToast('Account settings updated.', 'success');
}

function handleBillingSettingsSave(event) {
    event.preventDefault();
    const user = getCurrentUser();
    if (!user) return;

    const fullName = normalizeText(document.getElementById('billingName').value);
    const billingEmail = normalizeText(document.getElementById('billingEmail').value);
    const phone = normalizeText(document.getElementById('billingPhone').value);
    const addressLine1 = normalizeText(document.getElementById('billingAddress1').value);
    const addressLine2 = normalizeText(document.getElementById('billingAddress2').value);
    const city = normalizeText(document.getElementById('billingCity').value);
    const stateRegion = normalizeText(document.getElementById('billingState').value);
    const country = normalizeText(document.getElementById('billingCountry').value);
    const cardNumberRaw = normalizeText(document.getElementById('billingCardNumber').value).replace(/\s+/g, '');
    const expMonth = normalizeText(document.getElementById('billingExpMonth').value);
    const expYear = normalizeText(document.getElementById('billingExpYear').value);
    const zip = normalizeText(document.getElementById('billingZip').value);

    if (!fullName || !billingEmail || !addressLine1 || !city || !stateRegion || !country || !zip || !expMonth || !expYear || cardNumberRaw.length < 12) {
        showToast('Complete all billing fields with valid values.', 'info');
        return;
    }
    if (!basicEmailValid(billingEmail)) {
        showToast('Enter a valid billing email.', 'info');
        return;
    }

    const last4 = cardNumberRaw.slice(-4);
    updateUserInStore(user.id, function(target) {
        target.billing = {
            fullName: fullName,
            billingEmail: billingEmail,
            phone: phone,
            addressLine1: addressLine1,
            addressLine2: addressLine2,
            city: city,
            stateRegion: stateRegion,
            country: country,
            postalCode: zip,
            zip: zip,
            cardLast4: last4,
            expMonth: expMonth,
            expYear: expYear
        };
    });
    showToast('Billing settings saved.', 'success');
    openSettingsHub('billing');
}

function toggleUserAdmin(userId) {
    const me = getCurrentUser();
    if (!isRootAdmin(me)) {
        showToast('Only the main admin account can change admin access.', 'info');
        return;
    }

    const store = getStore();
    const target = store.users.find(function(user) {
        return user.id === userId;
    });
    if (!target) return;

    if (target.isRootAdmin) {
        showToast('Root admin permissions cannot be changed.', 'info');
        return;
    }

    target.isAdmin = !target.isAdmin;
    saveStore(store);
    openUserManagement();
    showToast(target.username + (target.isAdmin ? ' is now an admin.' : ' admin access removed.'), 'success');
}

function openUserManagement() {
    const me = getCurrentUser();
    if (!isRootAdmin(me)) {
        showToast('Only the admin account can manage admin access.', 'info');
        return;
    }

    const modal = openAppModal(
        'userManagementModal',
        'Created Users',
        '<input id="userSearchInput" class="user-search-input" type="text" placeholder="Search username or email...">' +
        '<div id="userManagementList" class="user-list"></div>'
    );

    const searchInput = modal.querySelector('#userSearchInput');
    const listEl = modal.querySelector('#userManagementList');

    function render(query) {
        const q = normalizeIdentity(query || '');
        const users = getStore().users.slice().sort(function(a, b) {
            return a.username.localeCompare(b.username);
        }).filter(function(user) {
            if (!q) return true;
            return normalizeIdentity(user.username).includes(q) || normalizeIdentity(user.email).includes(q);
        });

        let html = '';
        users.forEach(function(user) {
            const badge = user.isRootAdmin ? '<span class="user-badge root">Root Admin</span>' : user.isAdmin ? '<span class="user-badge admin">Admin</span>' : '<span class="user-badge">User</span>';
            const action = user.isRootAdmin
                ? '<button type="button" class="small-btn" disabled>Locked</button>'
                : '<button type="button" class="small-btn" data-user-id="' + escapeHtml(user.id) + '">' + (user.isAdmin ? 'Remove Admin' : 'Make Admin') + '</button>';

            html +=
                '<div class="user-row">' +
                '<div class="user-main">' +
                '<div class="user-name">' + escapeHtml(user.username) + '</div>' +
                '<div class="user-email">' + escapeHtml(user.email) + '</div>' +
                '</div>' +
                '<div class="user-actions">' + badge + action + '</div>' +
                '</div>';
        });

        if (!html) html = '<p class="empty-list-text">No users found.</p>';
        listEl.innerHTML = html;
        listEl.querySelectorAll('button[data-user-id]').forEach(function(button) {
            button.addEventListener('click', function() {
                toggleUserAdmin(button.getAttribute('data-user-id'));
            });
        });
    }

    searchInput.addEventListener('input', function() {
        render(searchInput.value);
    });

    render('');
}

function closeAccountDropdown() {
    document.querySelectorAll('.account-menu.open').forEach(function(menu) {
        menu.classList.remove('open');
    });
}

function renderLoggedOutActions(navActions) {
    navActions.innerHTML =
        '<button class="signup-btn" type="button">Sign Up</button>' +
        '<button class="login-btn" type="button">Login</button>';

    navActions.querySelector('.signup-btn').addEventListener('click', function() {
        openLoginModal('signup');
    });

    navActions.querySelector('.login-btn').addEventListener('click', function() {
        openLoginModal('signin');
    });
}

function logoutCurrentUser() {
    adminEditMode = false;
    setEditableState(false);
    setRosterEditorControlsVisible(false);
    clearSession();
    updateAuthButtons(null);
    showToast('You logged out.', 'info');
}

function renderLoggedInActions(navActions, user) {
    const canEdit = isAdminUser(user);
    const canManageAdmins = isRootAdmin(user);

    navActions.innerHTML =
        (canEdit ? '<button id="adminEditBtn" class="admin-edit-btn" type="button">Edit</button>' : '') +
        '<div class="account-menu" id="accountMenu">' +
        '<button class="account-trigger" id="accountTrigger" type="button">' + escapeHtml(user.username) + ' v</button>' +
        '<div class="account-dropdown" id="accountDropdown">' +
        '<button type="button" data-action="account-settings">Account Settings</button>' +
        '<button type="button" data-action="billing-settings">Billing Settings</button>' +
        '<button type="button" data-action="security">Security</button>' +
        (canManageAdmins ? '<button type="button" data-action="manage-users">Manage Admin Access</button>' : '') +
        '<div class="menu-divider"></div>' +
        '<button type="button" data-action="logout">Log Out</button>' +
        '</div>' +
        '</div>';

    const accountMenu = navActions.querySelector('#accountMenu');
    const accountTrigger = navActions.querySelector('#accountTrigger');
    const dropdown = navActions.querySelector('#accountDropdown');

    accountTrigger.addEventListener('click', function(event) {
        event.stopPropagation();
        accountMenu.classList.toggle('open');
    });

    dropdown.addEventListener('click', function(event) {
        const actionEl = event.target.closest('button[data-action]');
        if (!actionEl) return;

        const action = actionEl.getAttribute('data-action');
        if (action === 'logout') {
            logoutCurrentUser();
            closeAccountDropdown();
            return;
        }

        if (action === 'account-settings') openAccountSettings();
        if (action === 'billing-settings') openBillingSettings();
        if (action === 'security') showToast('Security settings coming soon.', 'info');
        if (action === 'manage-users') openUserManagement();

        closeAccountDropdown();
    });

    if (canEdit) {
        navActions.querySelector('#adminEditBtn').addEventListener('click', function() {
            setAdminEditMode(!adminEditMode);
        });
    }
}

function updateAuthButtons(currentUser) {
    const navActions = document.querySelector('header .nav-actions');
    if (!navActions) return;

    if (currentUser) {
        renderLoggedInActions(navActions, currentUser);
        return;
    }

    renderLoggedOutActions(navActions);
}

function initGoogleButtons() {
    if (!document.getElementById('loginModal')) return;
    if (document.getElementById('googleAuthRow')) return;

    const signinForm = document.getElementById('signinForm');
    const signupForm = document.getElementById('signupForm');
    if (!signinForm || !signupForm) return;

    const row = document.createElement('div');
    row.id = 'googleAuthRow';
    row.className = 'google-auth-row';
    row.innerHTML =
        '<div class="google-divider">or</div>' +
        '<button type="button" class="google-auth-btn">Continue with Google</button>';

    signupForm.insertAdjacentElement('afterend', row);

    row.querySelector('.google-auth-btn').addEventListener('click', handleGoogleAuth);
}

function initForgotPasswordUI() {
    const signinForm = document.getElementById('signinForm');
    if (!signinForm) return;
    if (document.getElementById('forgotPasswordBtn')) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'forgotPasswordBtn';
    button.className = 'forgot-password-btn';
    button.textContent = 'Forgot password?';
    button.addEventListener('click', openForgotPasswordFlow);
    signinForm.appendChild(button);
}

function buildCaptchaChallenge() {
    const first = Math.floor(Math.random() * 9) + 1;
    const second = Math.floor(Math.random() * 9) + 1;
    return {
        prompt: 'What is ' + first + ' + ' + second + '?',
        answer: String(first + second)
    };
}

function generateResetCode() {
    return String(Math.floor(100000 + Math.random() * 900000));
}

function closeAppModalById(id) {
    const overlay = document.getElementById(id);
    if (!overlay) return;
    overlay.classList.remove('open');
    setTimeout(function() {
        if (overlay.parentNode) overlay.remove();
    }, 180);
}

function openForgotPasswordFlow() {
    const captcha = buildCaptchaChallenge();
    openAppModal(
        'forgotPasswordModal',
        'Forgot Password',
        '<form id="forgotPasswordRequestForm" class="settings-form">' +
        '<label>Account Email</label>' +
        '<input id="forgotEmailInput" type="email" placeholder="you@example.com" required>' +
        '<label>Captcha</label>' +
        '<div class="captcha-row">' +
        '<span class="captcha-question" id="forgotCaptchaPrompt">' + escapeHtml(captcha.prompt) + '</span>' +
        '<input id="forgotCaptchaInput" type="text" placeholder="Answer" inputmode="numeric" required>' +
        '</div>' +
        '<div class="settings-actions">' +
        '<button type="submit" class="settings-save-btn">Send Reset Code</button>' +
        '</div>' +
        '</form>'
    );

    const form = document.getElementById('forgotPasswordRequestForm');
    if (!form) return;
    form.addEventListener('submit', function(event) {
        event.preventDefault();
        const email = normalizeText(document.getElementById('forgotEmailInput').value);
        const captchaInput = normalizeText(document.getElementById('forgotCaptchaInput').value);
        if (!basicEmailValid(email)) {
            showToast('Enter a valid email.', 'info');
            return;
        }
        if (captchaInput !== captcha.answer) {
            showToast('Captcha answer is incorrect.', 'info');
            return;
        }

        const user = findUserByEmail(email);
        if (!user) {
            showToast('If the email exists, a code was sent.', 'info');
            return;
        }

        const code = generateResetCode();
        setPasswordResetCode(user.email, user.id, code);
        sendPasswordResetEmail(user, code).catch(function() {});
        closeAppModalById('forgotPasswordModal');
        openResetCodeEntry(user.email);
    });
}

function openResetCodeEntry(email) {
    const modal = openAppModal(
        'resetPasswordModal',
        'Reset Password',
        '<p class="reset-copy">Enter the verification code sent to <strong>' + escapeHtml(email) + '</strong>.</p>' +
        '<form id="resetPasswordForm" class="settings-form">' +
        '<label>Verification Code</label>' +
        '<input id="resetCodeInput" type="text" maxlength="6" placeholder="6-digit code" required>' +
        '<label>New Password</label>' +
        '<input id="resetNewPasswordInput" type="password" required>' +
        '<label>Confirm New Password</label>' +
        '<input id="resetConfirmPasswordInput" type="password" required>' +
        '<div class="settings-actions">' +
        '<button type="button" id="resetResendBtn" class="settings-close-btn" disabled>Resend Code (30s)</button>' +
        '<button type="submit" class="settings-save-btn">Update Password</button>' +
        '</div>' +
        '</form>'
    );

    const overlay = document.getElementById('resetPasswordModal');
    const form = document.getElementById('resetPasswordForm');
    if (!form || !modal || !overlay) return;
    const resendBtn = modal.querySelector('#resetResendBtn');
    let resendUnlockAt = Date.now() + RESET_RESEND_SECONDS * 1000;
    let countdownId = null;

    function updateResendButton() {
        if (!resendBtn) return;
        const remaining = Math.max(0, Math.ceil((resendUnlockAt - Date.now()) / 1000));
        if (remaining > 0) {
            resendBtn.disabled = true;
            resendBtn.textContent = 'Resend Code (' + remaining + 's)';
            return;
        }
        resendBtn.disabled = false;
        resendBtn.textContent = 'Resend Code';
    }

    function cleanup() {
        if (countdownId) {
            clearInterval(countdownId);
            countdownId = null;
        }
    }

    updateResendButton();
    countdownId = setInterval(updateResendButton, 1000);

    modal.querySelector('.app-modal-close').addEventListener('click', cleanup);
    overlay.addEventListener('click', function(event) {
        if (event.target === overlay) cleanup();
    });

    if (resendBtn) {
        resendBtn.addEventListener('click', function() {
            if (Date.now() < resendUnlockAt) return;
            const user = findUserByEmail(email);
            if (!user) {
                showToast('Unable to resend for this account.', 'info');
                return;
            }
            const code = generateResetCode();
            setPasswordResetCode(user.email, user.id, code);
            sendPasswordResetEmail(user, code).catch(function() {});
            resendUnlockAt = Date.now() + RESET_RESEND_SECONDS * 1000;
            updateResendButton();
            showToast('Verification code resent.', 'success');
        });
    }

    form.addEventListener('submit', function(event) {
        event.preventDefault();
        const code = normalizeText(document.getElementById('resetCodeInput').value);
        const newPassword = document.getElementById('resetNewPasswordInput').value;
        const confirm = document.getElementById('resetConfirmPasswordInput').value;

        const resetEntry = verifyPasswordResetCode(email, code);
        if (!resetEntry) {
            showToast('Invalid or expired code.', 'info');
            return;
        }
        if (newPassword.length < 6) {
            showToast('Password must be at least 6 characters.', 'info');
            return;
        }
        if (newPassword !== confirm) {
            showToast('Passwords do not match.', 'info');
            return;
        }

        updateUserInStore(resetEntry.userId, function(target) {
            target.password = newPassword;
            if (!Array.isArray(target.providers)) target.providers = [];
            if (target.providers.indexOf('local') === -1) target.providers.push('local');
        });
        clearPasswordResetCode(email);
        cleanup();
        closeAppModalById('resetPasswordModal');
        showToast('Password updated. You can log in now.', 'success');
        switchAuthTab('signin');
    });
}

function buyItem(itemName, price) {
    const user = getCurrentUser();
    if (!user) {
        showToast('Please log in to purchase.', 'info');
        openLoginModal('signin');
        return;
    }

    const billing = getBilling(user);
    if (!billing.cardLast4) {
        showToast('Add billing info before checkout.', 'info');
        openSettingsHub('billing');
        return;
    }

    const total = Number(price).toFixed(2);
    const orderId = 'YCG-' + Date.now().toString(36).toUpperCase();
    showToast('Order ' + orderId + ' placed for ' + itemName + ' ($' + total + ').', 'success');
}

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function checkLoginStatus() {
    const user = getCurrentUser();
    updateAuthButtons(user);
}

window.addEventListener('click', function(event) {
    const loginModal = document.getElementById('loginModal');
    if (loginModal && event.target === loginModal) {
        closeLoginModal();
    }

    if (!event.target.closest('.account-menu')) {
        closeAccountDropdown();
    }
});

document.addEventListener('click', handleAdminEditableLinkClick);
document.addEventListener('click', handleRosterBannerClick);

window.addEventListener('load', function() {
    migrateLegacyAccounts();
    seedAdminAccount();
    initCloudSync();
    applyPageEdits();
    initGoogleButtons();
    initForgotPasswordUI();
    checkLoginStatus();
});

