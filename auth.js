import { supabase, supabaseConfigError } from './supabase.js';

const PROFILE_KEY = 'smartlib.demoProfile';
let noticeTimer;
let currentUser = null;

function profileStorageKey() {
  return currentUser ? `${PROFILE_KEY}.${currentUser.id}` : PROFILE_KEY;
}

function getStoredProfile() {
  try {
    const saved = localStorage.getItem(profileStorageKey());
    return saved ? JSON.parse(saved) : null;
  } catch {
    return null;
  }
}

function saveProfile(profile) {
  localStorage.setItem(profileStorageKey(), JSON.stringify(profile));
}

function showNotice(message, type) {
  const notice = document.querySelector('.auth-notice');
  if (!notice) return;
  notice.textContent = message;
  notice.classList.toggle('error', type === 'error');
  notice.classList.add('visible');
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => notice.classList.remove('visible'), 7000);
}

function initials(name) {
  return (name || 'Student').trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
}

function navigateToDashboard() {
  window.location.href = 'dashboard.html';
}

function profileFromUser(user) {
  const metadata = user.user_metadata || {};
  const saved = getStoredProfile();
  return {
    ...(saved && saved.email === user.email ? saved : {}),
    name: metadata.full_name || metadata.name || saved?.name || user.email?.split('@')[0] || 'Student',
    studentId: metadata.student_id || saved?.studentId || '',
    college: metadata.college || saved?.college || '',
    email: user.email || '',
    department: metadata.department || saved?.department || '',
    year: metadata.year || saved?.year || ''
  };
}

async function requireAuthenticatedUser() {
  if (!['dashboard', 'profile', 'settings'].includes(document.body.dataset.page)) return;
  if (!supabase) {
    showStudentToast(supabaseConfigError);
    return;
  }
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    showStudentToast(error.message);
    return;
  }
  if (!data.session) {
    window.location.replace('login.html');
    return;
  }
  currentUser = data.session.user;
  saveProfile(profileFromUser(currentUser));
  renderStudent();
  loadDashboardConversations();
  renderSettingsForm();
}

document.querySelectorAll('[data-password-toggle]').forEach(button => {
  button.addEventListener('click', () => {
    const input = document.getElementById(button.dataset.passwordToggle);
    const visible = input.type === 'text';
    input.type = visible ? 'password' : 'text';
    button.setAttribute('aria-label', visible ? 'Show password' : 'Hide password');
    button.innerHTML = `<i data-lucide="${visible ? 'eye' : 'eye-off'}"></i>`;
    if (window.lucide) lucide.createIcons();
  });
});

document.querySelectorAll('.auth-google').forEach(button => {
  button.addEventListener('click', async () => {
    if (!supabase) {
      showNotice(supabaseConfigError, 'error');
      return;
    }
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/dashboard.html` }
    });
    if (error) showNotice(error.message, 'error');
  });
});

const loginForm = document.querySelector('#login-form');
if (loginForm) {
  loginForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!loginForm.reportValidity()) return;
    if (!supabase) {
      showNotice(supabaseConfigError, 'error');
      return;
    }
    const email = loginForm.elements.email.value.trim().toLowerCase();
    const password = loginForm.elements.password.value;
    const submitButton = loginForm.querySelector('[type="submit"]');
    submitButton.disabled = true;
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
      currentUser = data.user;
      saveProfile(profileFromUser(currentUser));
      showNotice('Signed in. Opening your dashboard…');
      window.setTimeout(navigateToDashboard, 500);
    } catch (error) {
      showNotice(error.message || 'Could not sign in. Check your credentials and try again.', 'error');
    } finally {
      submitButton.disabled = false;
    }
  });
}

const registerForm = document.querySelector('#register-form');
if (registerForm) {
  const password = registerForm.elements.password;
  const confirmPassword = registerForm.elements.confirmPassword;
  const checkPasswords = () => {
    confirmPassword.setCustomValidity(confirmPassword.value && confirmPassword.value !== password.value ? 'Passwords do not match.' : '');
  };
  password.addEventListener('input', checkPasswords);
  confirmPassword.addEventListener('input', checkPasswords);
  registerForm.addEventListener('submit', async event => {
    event.preventDefault();
    checkPasswords();
    if (!registerForm.reportValidity()) return;
    if (!supabase) {
      showNotice(supabaseConfigError, 'error');
      return;
    }
    const profile = {
      name: registerForm.elements.fullName.value.trim(),
      studentId: registerForm.elements.studentId.value.trim(),
      college: registerForm.elements.college.value.trim(),
      email: registerForm.elements.email.value.trim().toLowerCase(),
      department: registerForm.elements.department.value,
      year: registerForm.elements.year.value
    };
    const submitButton = registerForm.querySelector('[type="submit"]');
    submitButton.disabled = true;
    try {
      const { data, error } = await supabase.auth.signUp({
        email: profile.email,
        password: registerForm.elements.password.value,
        options: {
          data: {
            full_name: profile.name,
            student_id: profile.studentId,
            college: profile.college,
            department: profile.department,
            year: profile.year
          },
          emailRedirectTo: `${window.location.origin}/dashboard.html`
        }
      });
      if (error) throw error;
      if (!data.user) throw new Error('Supabase did not return a user. Please try again.');
      currentUser = data.user;
      saveProfile(profile);
      if (!data.session) {
        showNotice('Account created. Check your email to confirm it, then sign in.');
        return;
      }
      showNotice(`Welcome to SmartLib, ${profile.name.split(/\s+/)[0]}! Opening your dashboard…`);
      window.setTimeout(navigateToDashboard, 500);
    } catch (error) {
      showNotice(error.message || 'Could not create your account. Please try again.', 'error');
    } finally {
      submitButton.disabled = false;
    }
  });
}

const resetForm = document.querySelector('#reset-form');
if (resetForm) {
  resetForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!resetForm.reportValidity()) return;
    if (!supabase) {
      showNotice(supabaseConfigError, 'error');
      return;
    }
    const email = resetForm.elements.email.value.trim();
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/settings.html`
      });
      if (error) throw error;
      showNotice(`If an account exists for ${email}, password reset instructions have been sent.`);
    } catch (error) {
      showNotice(error.message || 'Could not request a password reset.', 'error');
    }
  });
}

function renderStudent() {
  const profile = getStoredProfile() || (currentUser ? profileFromUser(currentUser) : null) || {
    name: 'Student',
    studentId: '',
    college: '',
    email: '',
    department: '',
    year: ''
  };
  document.querySelectorAll('[data-student-name]').forEach(element => element.textContent = profile.name);
  document.querySelectorAll('[data-student-email]').forEach(element => element.textContent = profile.email);
  document.querySelectorAll('[data-student-initials]').forEach(element => element.textContent = initials(profile.name));
  document.querySelectorAll('[data-profile-value]').forEach(input => {
    const key = input.dataset.profileValue;
    if (profile[key]) input.value = profile[key];
  });
  document.querySelectorAll('[data-profile-text]').forEach(element => {
    const key = element.dataset.profileText;
    if (profile[key]) element.textContent = profile[key];
  });
}
renderStudent();

document.querySelectorAll('[data-demo-logout]').forEach(button => {
  button.addEventListener('click', async event => {
    event.preventDefault();
    if (!supabase) {
      window.location.href = 'index.html';
      return;
    }
    const { error } = await supabase.auth.signOut();
    if (error) {
      showStudentToast(error.message);
      return;
    }
    currentUser = null;
    window.location.href = 'index.html';
  });
});

const sidebarToggle = document.querySelector('.student-menu-toggle');
if (sidebarToggle) {
  sidebarToggle.addEventListener('click', () => {
    const sidebar = document.querySelector('.student-sidebar');
    const open = sidebar.classList.toggle('open');
    sidebarToggle.setAttribute('aria-expanded', String(open));
    sidebarToggle.setAttribute('aria-label', open ? 'Close dashboard navigation' : 'Open dashboard navigation');
    sidebarToggle.innerHTML = `<i data-lucide="${open ? 'x' : 'menu'}"></i>`;
    if (window.lucide) lucide.createIcons();
  });
}
document.querySelectorAll('.student-nav a').forEach(link => {
  link.addEventListener('click', () => document.querySelector('.student-sidebar').classList.remove('open'));
});

const profileForm = document.querySelector('#profile-form');
if (profileForm) {
  const editButton = document.querySelector('#edit-profile');
  const saveButton = document.querySelector('#save-profile');
  const cancelButton = document.querySelector('#cancel-profile');
  const fields = [...profileForm.querySelectorAll('[data-profile-value]')];
  editButton.addEventListener('click', () => {
    fields.forEach(field => field.disabled = false);
    editButton.hidden = true;
    saveButton.hidden = false;
    cancelButton.hidden = false;
    fields[0].focus();
  });
  cancelButton.addEventListener('click', () => {
    renderStudent();
    fields.forEach(field => field.disabled = true);
    editButton.hidden = false;
    saveButton.hidden = true;
    cancelButton.hidden = true;
  });
  profileForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!profileForm.reportValidity()) return;
    if (!supabase || !currentUser) {
      showStudentToast(supabaseConfigError || 'Please sign in again to update your profile.');
      return;
    }
    const current = getStoredProfile() || profileFromUser(currentUser);
    fields.forEach(field => current[field.dataset.profileValue] = field.value.trim());
    const { error } = await supabase.auth.updateUser({
      data: {
        full_name: current.name,
        student_id: current.studentId,
        college: current.college,
        department: current.department,
        year: current.year
      }
    });
    if (error) {
      showStudentToast(error.message);
      return;
    }
    saveProfile(current);
    renderStudent();
    fields.forEach(field => field.disabled = true);
    editButton.hidden = false;
    saveButton.hidden = true;
    cancelButton.hidden = true;
    showStudentToast('Profile details updated.');
  });
}

function showStudentToast(message) {
  const toast = document.querySelector('.student-toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('visible');
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => toast.classList.remove('visible'), 3000);
}

const changePasswordForm = document.querySelector('#change-password-form');
if (changePasswordForm) {
  changePasswordForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!changePasswordForm.reportValidity()) return;
    if (changePasswordForm.elements.newPassword.value !== changePasswordForm.elements.confirmPassword.value) {
      showStudentToast('The new passwords do not match.');
      changePasswordForm.elements.confirmPassword.focus();
      return;
    }
    if (!supabase) {
      showStudentToast(supabaseConfigError);
      return;
    }
    const { error } = await supabase.auth.updateUser({
      password: changePasswordForm.elements.newPassword.value
    });
    if (error) {
      showStudentToast(error.message);
      return;
    }
    changePasswordForm.reset();
    showStudentToast('Password updated.');
  });
}

document.querySelectorAll('[data-preference]').forEach(input => {
  const key = `smartlib.preference.${input.dataset.preference}`;
  input.checked = localStorage.getItem(key) === 'true';
  input.addEventListener('change', () => {
    localStorage.setItem(key, String(input.checked));
    if (input.dataset.preference === 'theme') document.body.classList.toggle('theme-dusk', input.checked);
    showStudentToast('Preference updated for this browser demo.');
  });
});

const themePreference = document.querySelector('[data-preference="theme"]');
if (themePreference && themePreference.checked) document.body.classList.add('theme-dusk');

const settingsForm = document.querySelector('#account-settings-form');
function renderSettingsForm() {
  if (!settingsForm || !currentUser) return;
  const profile = getStoredProfile() || profileFromUser(currentUser);
  settingsForm.elements.fullName.value = profile.name || '';
  settingsForm.elements.college.value = profile.college || '';
  settingsForm.elements.email.value = profile.email || '';
}

if (settingsForm) {
  settingsForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!supabase || !currentUser) {
      showStudentToast(supabaseConfigError || 'Please sign in again to update your account.');
      return;
    }
    const profile = getStoredProfile() || profileFromUser(currentUser);
    profile.name = settingsForm.elements.fullName.value.trim();
    profile.college = settingsForm.elements.college.value.trim();
    profile.email = settingsForm.elements.email.value.trim().toLowerCase();
    const update = {
      data: {
        full_name: profile.name,
        college: profile.college
      }
    };
    if (profile.email !== currentUser.email) update.email = profile.email;
    const { error } = await supabase.auth.updateUser(update);
    if (error) {
      showStudentToast(error.message);
      return;
    }
    saveProfile(profile);
    renderStudent();
    showStudentToast(profile.email === currentUser.email
      ? 'Account details updated.'
      : 'Check your new email address to confirm the change.');
  });
}

document.querySelectorAll('[data-upload-demo]').forEach(button => {
  const input = document.querySelector('#student-upload-input');
  if (!input) return;
  button.addEventListener('click', () => input.click());
});
const studentUploadInput = document.querySelector('#student-upload-input');
if (studentUploadInput) {
  studentUploadInput.addEventListener('change', async () => {
    const files = [...studentUploadInput.files];
    studentUploadInput.value = '';
    for (const file of files) {
      if (!file.name.toLowerCase().endsWith('.pdf') || file.size > 50 * 1024 * 1024) {
        showStudentToast(`${file.name}: choose a PDF no larger than 50 MB.`);
        continue;
      }
      const body = new FormData();
      body.append('file', file);
      showStudentToast(`Uploading and indexing ${file.name}…`);
      try {
        const response = await fetch('/api/upload', { method: 'POST', body });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Upload failed.');
        showStudentToast(`${result.document.title} is ready in your library.`);
      } catch (error) {
        showStudentToast(error.message || 'Could not reach SmartLib. Start the local Flask server.');
      }
    }
    loadDashboardDocuments();
  });
}

async function loadDashboardDocuments() {
  const container = document.querySelector('#dashboard-documents');
  if (!container) return;
  try {
    const response = await fetch('/api/documents');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not load documents.');
    document.querySelectorAll('[data-document-count]').forEach(element => {
      element.textContent = result.documents.length;
    });
    const indexedChunks = result.documents.reduce((total, item) => total + item.chunks, 0);
    document.querySelectorAll('[data-indexed-chunk-count]').forEach(element => {
      element.textContent = indexedChunks;
    });
    container.replaceChildren();
    if (!result.documents.length) {
      const empty = document.createElement('p');
      empty.className = 'auth-small-note';
      empty.textContent = 'No PDFs uploaded yet. Add a document to start your library.';
      container.append(empty);
      return;
    }
    result.documents.slice(0, 5).forEach(libraryDocument => {
      const row = document.createElement('a');
      row.className = 'student-doc-row';
      row.href = 'index.html#library';
      const cover = document.createElement('span');
      cover.className = 'student-doc-cover';
      const icon = document.createElement('i');
      icon.dataset.lucide = 'file-text';
      cover.append(icon);
      const info = document.createElement('span');
      info.className = 'student-doc-info';
      const title = document.createElement('b');
      title.textContent = libraryDocument.title;
      const status = document.createElement('small');
      status.textContent = libraryDocument.status === 'ready'
        ? `${libraryDocument.pages} pages · Indexed`
        : `${libraryDocument.status}${libraryDocument.error ? ` · ${libraryDocument.error}` : ''}`;
      info.append(title, status);
      row.append(cover, info);
      container.append(row);
    });
    requireAuthenticatedUser();

    if (window.lucide) lucide.createIcons();
  } catch (error) {
    showStudentToast(error.message || 'Start the local Flask server to load documents.');
  }
}
loadDashboardDocuments();

function loadDashboardConversations() {
  const container = document.querySelector('#dashboard-conversations');
  if (!container) return;
  let saved;
  try {
    const historyKey = currentUser
      ? `smartlib.localConversation.${currentUser.id}`
      : 'smartlib.localConversation.anonymous';
    saved = JSON.parse(localStorage.getItem(historyKey) || '[]');
  } catch {
    showStudentToast('Saved chat history could not be read.');
    return;
  }
  const questions = Array.isArray(saved)
    ? saved.filter(message => message && message.role === 'user' && typeof message.content === 'string').slice(-5).reverse()
    : [];
  document.querySelectorAll('[data-conversation-count]').forEach(element => {
    element.textContent = Array.isArray(saved)
      ? saved.filter(message => message && message.role === 'user').length
      : 0;
  });
  container.replaceChildren();
  if (!questions.length) {
    const empty = document.createElement('p');
    empty.className = 'auth-small-note';
    empty.textContent = 'No conversations yet. Ask a question in the assistant.';
    container.append(empty);
    return;
  }
  questions.forEach(message => {
    const row = document.createElement('a');
    row.className = 'conversation-row';
    row.href = 'index.html#assistant';
    const iconWrap = document.createElement('span');
    iconWrap.className = 'conversation-icon';
    const icon = document.createElement('i');
    icon.dataset.lucide = 'message-square-text';
    iconWrap.append(icon);
    const content = document.createElement('span');
    const question = document.createElement('b');
    question.textContent = message.content;
    const mode = document.createElement('small');
    mode.textContent = 'Saved on this device';
    content.append(question, mode);
    row.append(iconWrap, content);
    container.append(row);
  });
  if (window.lucide) lucide.createIcons();
}
loadDashboardConversations();

async function loadDashboardAIStatus() {
  const model = document.querySelector('[data-ai-model]');
  const status = document.querySelector('[data-ai-status]');
  if (!model || !status) return;
  try {
    const response = await fetch('/api/health');
    const result = await response.json();
    model.textContent = result.model || 'Unavailable';
    status.textContent = !result.ollama_connected
      ? 'Ollama is not running'
      : result.model_available ? 'Ready for local questions' : 'Model not installed';
  } catch {
    model.textContent = 'Unavailable';
    status.textContent = 'Start the local Flask server';
  }
}
loadDashboardAIStatus();

if (window.lucide) lucide.createIcons();
