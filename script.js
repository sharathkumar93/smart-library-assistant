import { supabase } from './supabase.js';

const header = document.querySelector('.site-header');
const progress = document.querySelector('.scroll-progress');
const menuToggle = document.querySelector('.menu-toggle');
const navLinks = document.querySelector('.nav-links');
const toast = document.querySelector('#toast');
const chatForm = document.querySelector('#chat-form');
const chatInput = document.querySelector('#chat-input');
const chatMessages = document.querySelector('#chat-messages');
const chatStatus = document.querySelector('#ai-status');
const chatStatusDot = document.querySelector('#ai-status-dot');
const uploadInput = document.querySelector('#upload-input');
const uploadStatus = document.querySelector('#upload-status');
const searchInput = document.querySelector('#library-search');
const categoryFilter = document.querySelector('#category-filter');
const libraryGrid = document.querySelector('#library-grid');
const searchResults = document.querySelector('#search-results');
const noResults = document.querySelector('#no-results');
const CHAT_STORAGE_KEY = 'smartlib.localConversation';

libraryGrid.replaceChildren();
const chatSendButton = chatForm.querySelector('.send-button');
chatSendButton.disabled = true;
let toastTimer;
let searchTimer;
let searchRequest = 0;
let documents = [];
let chatStorageKey = `${CHAT_STORAGE_KEY}.anonymous`;
let history = [];
let chatReady = false;

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), 3500);
}

async function apiRequest(path, options) {
  const response = await fetch(path, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status}).`);
  return body;
}

function updateScrollUI() {
  const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
  progress.style.width = `${maxScroll > 0 ? (window.scrollY / maxScroll) * 100 : 0}%`;
  header.classList.toggle('scrolled', window.scrollY > 24);
}
window.addEventListener('scroll', updateScrollUI, { passive: true });
updateScrollUI();

menuToggle.addEventListener('click', () => {
  const isOpen = menuToggle.getAttribute('aria-expanded') === 'true';
  menuToggle.setAttribute('aria-expanded', String(!isOpen));
  menuToggle.setAttribute('aria-label', isOpen ? 'Open navigation menu' : 'Close navigation menu');
  navLinks.classList.toggle('open', !isOpen);
  menuToggle.innerHTML = `<i data-lucide="${isOpen ? 'menu' : 'x'}"></i>`;
  if (window.lucide) lucide.createIcons();
});
navLinks.querySelectorAll('a').forEach(link => link.addEventListener('click', () => {
  navLinks.classList.remove('open');
  menuToggle.setAttribute('aria-expanded', 'false');
  menuToggle.setAttribute('aria-label', 'Open navigation menu');
  menuToggle.innerHTML = '<i data-lucide="menu"></i>';
  if (window.lucide) lucide.createIcons();
}));

const revealObserver = new IntersectionObserver(entries => {
  entries.forEach(entry => {
    if (entry.isIntersecting) {
      entry.target.classList.add('visible');
      revealObserver.unobserve(entry.target);
    }
  });
}, { threshold: 0.12 });
document.querySelectorAll('.reveal').forEach(element => revealObserver.observe(element));

document.querySelectorAll('.faq-item').forEach(item => {
  item.addEventListener('toggle', () => {
    if (!item.open) return;
    document.querySelectorAll('.faq-item').forEach(other => {
      if (other !== item) other.open = false;
    });
  });
});

function loadHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem(chatStorageKey) || '[]');
    return Array.isArray(saved)
      ? saved.filter(item => item && ['user', 'assistant'].includes(item.role) && typeof item.content === 'string').slice(-20)
      : [];
  } catch {
    return [];
  }
}

function saveHistory() {
  localStorage.setItem(chatStorageKey, JSON.stringify(history.slice(-20)));
}

function setAIStatus(text, connected) {
  chatStatus.textContent = text;
  chatStatusDot.classList.toggle('status-offline', !connected);
  chatStatusDot.classList.toggle('status-online', connected);
}

async function refreshAIStatus() {
  const previewModel = document.querySelector('.dash-stats .stat-card:nth-child(3)');
  try {
    const status = await apiRequest('/api/health');
    const modelName = previewModel.querySelector('strong');
    const modelLabel = previewModel.querySelector(':scope > span');
    const modelStatus = previewModel.querySelector(':scope > small:last-child');
    modelLabel.textContent = 'Local AI model';
    modelName.textContent = status.model || 'Unavailable';
    if (!status.ollama_connected) {
      setAIStatus('Ollama not running', false);
      modelStatus.textContent = 'Ollama is not running';
    } else if (!status.model_available) {
      setAIStatus(`${status.model} not found`, false);
      modelStatus.textContent = 'Model not installed';
    } else {
      setAIStatus(`${status.model} ready`, true);
      modelStatus.textContent = 'Ready for local questions';
    }
  } catch {
    setAIStatus('Backend unavailable', false);
    if (previewModel) {
      previewModel.querySelector(':scope > span').textContent = 'Local AI model';
      previewModel.querySelector('strong').textContent = 'Unavailable';
      previewModel.querySelector(':scope > small:last-child').textContent = 'Start the local Flask server';
    }
  }
}

function addUserMessage(text) {
  const message = document.createElement('div');
  message.className = 'message user-message';
  message.textContent = text;
  chatMessages.append(message);
}

function addAssistantMessage(answer, mode, sources) {
  const wrapper = document.createElement('div');
  wrapper.className = 'assistant-message';
  const avatar = document.createElement('span');
  avatar.className = 'assistant-avatar';
  const icon = document.createElement('i');
  icon.dataset.lucide = 'sparkles';
  avatar.append(icon);

  const content = document.createElement('div');
  content.className = 'assistant-answer';
  const badge = document.createElement('span');
  badge.className = `answer-mode ${mode === 'library' ? 'grounded' : ''}`;
  badge.textContent = mode === 'library' ? 'From your library' : mode === 'not_found' ? 'Not found in sources' : mode === 'error' ? 'Request failed' : 'General AI answer';
  content.append(badge);
  answer.split(/\n{2,}/).filter(Boolean).forEach(text => {
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    content.append(paragraph);
  });
  if (sources.length) {
    const sourceList = document.createElement('div');
    sourceList.className = 'source-list';
    sources.forEach(source => {
      const card = document.createElement('div');
      card.className = 'source-card';
      const fileIcon = document.createElement('span');
      fileIcon.className = 'source-file';
      const iconElement = document.createElement('i');
      iconElement.dataset.lucide = 'file-text';
      fileIcon.append(iconElement);
      const label = document.createElement('span');
      const title = document.createElement('b');
      title.textContent = source.title;
      const page = document.createElement('small');
      page.textContent = `Page ${source.page}`;
      label.append(title, page);
      card.append(fileIcon, label);
      sourceList.append(card);
    });
    content.append(sourceList);
  }
  wrapper.append(avatar, content);
  chatMessages.append(wrapper);
  if (window.lucide) lucide.createIcons();
}

function addLoadingMessage() {
  const wrapper = document.createElement('div');
  wrapper.className = 'assistant-message';
  wrapper.dataset.loading = 'true';
  const avatar = document.createElement('span');
  avatar.className = 'assistant-avatar';
  avatar.textContent = '✦';
  const loading = document.createElement('div');
  loading.className = 'assistant-answer loading-answer';
  loading.textContent = 'Thinking with your local library…';
  wrapper.append(avatar, loading);
  chatMessages.append(wrapper);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return wrapper;
}

function renderHistory() {
  chatMessages.replaceChildren();
  if (!history.length) {
    const empty = document.createElement('p');
    empty.className = 'chat-empty';
    empty.textContent = 'Your conversation will appear here. Ask a question to get started.';
    chatMessages.append(empty);
    return;
  }
  history.forEach(message => {
    if (message.role === 'user') addUserMessage(message.content);
    else addAssistantMessage(message.content, message.mode || 'general', message.sources || []);
  });
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

chatForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!chatReady) return;
  const question = chatInput.value.trim();
  if (!question) {
    chatInput.focus();
    return;
  }
  chatSendButton.disabled = true;
  chatMessages.querySelector('.chat-empty')?.remove();
  addUserMessage(question);
  chatInput.value = '';
  const loadingMessage = addLoadingMessage();
  try {
    const response = await apiRequest('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: question,
        history: history.map(({ role, content }) => ({ role, content })),
        use_library: document.querySelector('#library-mode').checked
      })
    });
    loadingMessage.remove();
    addAssistantMessage(response.answer, response.mode, response.sources || []);
    history.push(
      { role: 'user', content: question },
      { role: 'assistant', content: response.answer, mode: response.mode, sources: response.sources || [] }
    );
    history = history.slice(-20);
    saveHistory();
    renderDashboardPreview();
  } catch (error) {
    loadingMessage.remove();
    addAssistantMessage(error.message, 'error', []);
    showToast(error.message);
    refreshAIStatus();
  } finally {
    chatSendButton.disabled = false;
    chatInput.focus();
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }
});

document.querySelectorAll('.suggestion').forEach(button => {
  button.addEventListener('click', () => {
    chatInput.value = button.dataset.question;
    chatInput.focus();
  });
});

document.querySelector('#clear-chat').addEventListener('click', () => {
  history = [];
  localStorage.removeItem(chatStorageKey);
  renderHistory();
  renderDashboardPreview();
});
renderHistory();
async function initializeChatHistory() {
  if (supabase) {
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error) throw error;
      if (data.session) chatStorageKey = `${CHAT_STORAGE_KEY}.${data.session.user.id}`;
    } catch (error) {
      showToast(`Could not load your sign-in session: ${error.message}`);
    }
  }
  history = loadHistory();
  renderHistory();
  renderDashboardPreview();
  chatReady = true;
  chatSendButton.disabled = false;
}
initializeChatHistory();
refreshAIStatus();
window.setInterval(refreshAIStatus, 30000);

document.querySelector('.attach-button').addEventListener('click', () => uploadInput.click());
document.querySelector('#upload-trigger').addEventListener('click', () => uploadInput.click());
document.querySelector('#library-upload').addEventListener('click', () => uploadInput.click());

function showUploadStatus(message, progressValue) {
  uploadStatus.hidden = false;
  uploadStatus.textContent = message;
  uploadStatus.style.setProperty('--upload-progress', `${progressValue}%`);
}

function uploadFile(file) {
  return new Promise((resolve, reject) => {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      reject(new Error(`${file.name}: only PDF files are supported.`));
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      reject(new Error(`${file.name}: files must be 50 MB or smaller.`));
      return;
    }
    const request = new XMLHttpRequest();
    request.open('POST', '/api/upload');
    request.upload.addEventListener('progress', event => {
      if (event.lengthComputable) {
        const progressValue = Math.round(event.loaded / event.total * 100);
        showUploadStatus(
          progressValue === 100
            ? `Processing and indexing ${file.name}…`
            : `Uploading ${file.name}… ${progressValue}%`,
          progressValue
        );
      }
    });
    request.addEventListener('load', () => {
      let response = {};
      try {
        response = JSON.parse(request.responseText);
      } catch {
        reject(new Error(`${file.name}: the server returned an invalid response.`));
        return;
      }
      if (request.status < 200 || request.status >= 300) {
        reject(new Error(response.error || `${file.name}: upload failed.`));
        return;
      }
      resolve(response.document);
    });
    request.addEventListener('error', () => reject(new Error(`Could not upload ${file.name}. Is the Flask server running?`)));
    const data = new FormData();
    data.append('file', file);
    request.send(data);
  });
}

uploadInput.addEventListener('change', async () => {
  const files = [...uploadInput.files];
  uploadInput.value = '';
  if (!files.length) return;
  for (const [index, file] of files.entries()) {
    try {
      showUploadStatus(`Preparing ${file.name}…`, 0);
      const document = await uploadFile(file);
      showUploadStatus(`${document.title} indexed · ${document.pages} pages`, 100);
      showToast(`${document.title} is ready in your library.`);
    } catch (error) {
      showUploadStatus(error.message, 0);
      showToast(error.message);
    }
    if (index < files.length - 1) await new Promise(resolve => window.setTimeout(resolve, 350));
  }
  await loadDocuments();
  window.setTimeout(() => { uploadStatus.hidden = true; }, 5000);
});

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function createDocumentCard(document, index) {
  const card = documentElement('article', 'library-card reveal visible');
  card.dataset.category = 'pdf';
  card.dataset.title = document.title;
  card.dataset.id = document.id;
  const cover = documentElement('div', `book-cover cover-uploaded cover-uploaded-${index % 3}`);
  const coverType = documentElement('span', '', 'LOCAL PDF');
  const coverIcon = documentElement('i');
  coverIcon.dataset.lucide = 'file-text';
  const coverTitle = documentElement('b', '', document.title);
  const coverFooter = documentElement('small', '', 'SMARTLIB LIBRARY');
  cover.append(coverType, coverIcon, coverTitle, coverFooter);

  const info = documentElement('div', 'library-card-info');
  const tag = documentElement('span', 'category-tag tag-blue', 'PDF DOCUMENT');
  const actions = documentElement('div', 'document-actions');
  const reindexButton = documentElement('button');
  reindexButton.type = 'button';
  reindexButton.dataset.action = 'reindex';
  reindexButton.dataset.id = document.id;
  reindexButton.setAttribute('aria-label', `Re-index ${document.title}`);
  const reindexIcon = documentElement('i');
  reindexIcon.dataset.lucide = 'refresh-cw';
  reindexButton.append(reindexIcon);
  const deleteButton = documentElement('button');
  deleteButton.type = 'button';
  deleteButton.dataset.action = 'delete';
  deleteButton.dataset.id = document.id;
  deleteButton.setAttribute('aria-label', `Delete ${document.title}`);
  const deleteIcon = documentElement('i');
  deleteIcon.dataset.lucide = 'trash-2';
  deleteButton.replaceChildren(deleteIcon);
  actions.append(reindexButton, deleteButton);
  const title = documentElement('h3', '', document.title);
  const status = documentElement('p', 'document-status', document.status === 'ready' ? 'Indexed and ready' : `${document.status}${document.error ? ` · ${document.error}` : ''}`);
  const metadata = documentElement('div');
  const pageInfo = documentElement('span');
  const pageIcon = documentElement('i');
  pageIcon.dataset.lucide = 'file-text';
  pageInfo.append(pageIcon, window.document.createTextNode(` ${document.pages} pages`));
  metadata.append(pageInfo, documentElement('span', '', formatBytes(document.size_bytes)));
  info.append(tag, actions, title, status, metadata);
  card.append(cover, info);
  return card;
}

function documentElement(tag, className, text) {
  const element = window.document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function renderDocuments() {
  const query = searchInput.value.trim().toLowerCase();
  const category = categoryFilter.value;
  const visible = documents.filter(item =>
    item.title.toLowerCase().includes(query) && (category === 'all' || category === 'pdf')
  );
  libraryGrid.replaceChildren(...visible.map(createDocumentCard));
  noResults.hidden = visible.length > 0 || documents.length > 0 && !query;
  if (!documents.length && !query) {
    noResults.hidden = false;
    noResults.textContent = 'Your library is empty. Upload a PDF to get started.';
  } else {
    noResults.textContent = 'No documents match your search. Upload a PDF or try a different title.';
  }
  if (window.lucide) lucide.createIcons();
}

function renderDashboardPreview() {
  const documentCount = documents.length;
  document.querySelector('.dash-sidebar .dash-nav[href="#library"] span').textContent = documentCount;
  document.querySelector('.dash-stats .stat-card:first-child strong').textContent = documentCount;

  const recentPanel = document.querySelector('.recent-panel');
  recentPanel.querySelectorAll('.recent-doc, .preview-empty').forEach(row => row.remove());
  const heading = recentPanel.querySelector('.panel-heading');
  const recentDocuments = documents.slice(0, 3).map((item, index) => {
    const row = documentElement('div', 'recent-doc');
    row.dataset.title = item.title;
    const cover = documentElement('span', `doc-cover cover-${['blue', 'purple', 'green'][index]}`);
    const icon = documentElement('i');
    icon.dataset.lucide = 'file-text';
    cover.append(icon);
    const details = documentElement('span');
    const title = documentElement('b', '', item.title);
    const status = documentElement('small', '', `${item.pages} pages · ${item.status}`);
    details.append(title, status);
    const pageCount = documentElement('span', 'doc-pages', `${formatBytes(item.size_bytes)}`);
    row.append(cover, details, pageCount);
    return row;
  });
  if (recentDocuments.length) {
    heading.after(...recentDocuments);
  } else {
    heading.after(documentElement('p', 'preview-empty', 'No uploaded PDFs yet. Add a document to see it here.'));
  }

  const questions = history.filter(item => item.role === 'user');
  document.querySelector('.dash-stats .stat-card:nth-child(2) strong').textContent = questions.length;
  document.querySelector('.dash-stats .stat-card:nth-child(2) > small').textContent = 'Saved on this device';
  const questionPanel = document.querySelector('.recent-questions');
  questionPanel.querySelectorAll('a, .preview-empty').forEach(item => item.remove());
  const recentQuestions = questions.slice(-2).reverse();
  if (recentQuestions.length) {
    recentQuestions.forEach(item => {
      const link = documentElement('a');
      link.href = '#assistant';
      link.append(document.createTextNode(item.content));
      const icon = documentElement('i');
      icon.dataset.lucide = 'arrow-up-right';
      link.append(icon);
      questionPanel.append(link);
    });
  } else {
    questionPanel.append(documentElement('p', 'preview-empty', 'No questions asked yet.'));
  }
  if (window.lucide) lucide.createIcons();
}

async function loadDocuments() {
  try {
    const response = await apiRequest('/api/documents');
    documents = response.documents;
    renderDocuments();
    renderDashboardPreview();
  } catch (error) {
    showToast(error.message);
  }
}
renderDashboardPreview();
loadDocuments();

let currentSearchResults = [];
function renderSearchResults() {
  searchResults.replaceChildren();
  if (!searchInput.value.trim() || !currentSearchResults.length) {
    searchResults.hidden = true;
    return;
  }
  searchResults.hidden = false;
  const heading = documentElement('h3', 'search-results-heading', 'Matching passages');
  searchResults.append(heading);
  currentSearchResults.forEach(result => {
    const item = documentElement('article', 'search-result');
    const title = documentElement('b', '', `${result.title} · Page ${result.page}`);
    const excerpt = documentElement('p', '', result.text);
    item.append(title, excerpt);
    searchResults.append(item);
  });
}

async function searchPassages(query, requestNumber) {
  if (!query) {
    currentSearchResults = [];
    renderSearchResults();
    return;
  }
  try {
    const response = await apiRequest('/api/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query })
    });
    if (requestNumber !== searchRequest) return;
    currentSearchResults = response.results;
    renderSearchResults();
  } catch (error) {
    if (requestNumber === searchRequest) showToast(error.message);
  }
}

searchInput.addEventListener('input', () => {
  renderDocuments();
  window.clearTimeout(searchTimer);
  const query = searchInput.value.trim();
  const requestNumber = ++searchRequest;
  searchTimer = window.setTimeout(() => searchPassages(query, requestNumber), 300);
});
categoryFilter.addEventListener('change', renderDocuments);
document.querySelectorAll('.view-button').forEach(button => {
  button.addEventListener('click', () => {
    document.querySelectorAll('.view-button').forEach(view => view.classList.toggle('active', view === button));
    libraryGrid.classList.toggle('list-view', button.dataset.view === 'list');
  });
});

libraryGrid.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const { id, action } = button.dataset;
  if (action === 'delete' && !window.confirm('Delete this PDF and its local index?')) return;
  button.disabled = true;
  try {
    if (action === 'delete') {
      await apiRequest(`/api/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
      showToast('Document deleted from your local library.');
    } else {
      const response = await apiRequest('/api/reindex', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ document_id: id })
      });
      const failed = response.documents.find(item => item.status === 'failed');
      showToast(failed ? `${failed.title}: ${failed.error}` : 'Document re-indexed.');
    }
    await loadDocuments();
  } catch (error) {
    button.disabled = false;
    showToast(error.message);
  }
});

document.querySelector('#reindex-library').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  showUploadStatus('Re-indexing library documents…', 0);
  try {
    const response = await apiRequest('/api/reindex', { method: 'POST' });
    const failed = response.documents.filter(item => item.status === 'failed');
    showToast(
      failed.length
        ? `Re-indexed ${response.reindexed - failed.length}; ${failed.length} failed.`
        : `Re-indexed ${response.reindexed} document(s).`
    );
    await loadDocuments();
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
    uploadStatus.hidden = true;
  }
});

document.querySelectorAll('.dash-search').forEach(form => {
  const input = form.querySelector('input');
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && input.value.trim()) {
      event.preventDefault();
      searchInput.value = input.value.trim();
      searchInput.dispatchEvent(new Event('input'));
      document.querySelector('#library').scrollIntoView({ behavior: 'smooth' });
    }
  });
});

document.querySelector('.recent-panel').addEventListener('click', event => {
  const element = event.target.closest('.recent-doc');
  if (element) {
    const title = element.dataset.title;
    searchInput.value = title;
    searchInput.dispatchEvent(new Event('input'));
    document.querySelector('#library').scrollIntoView({ behavior: 'smooth' });
  }
});

document.querySelectorAll('a[href="#contact"]').forEach(link => {
  if (link.matches('.footer-contact a')) return;
  link.addEventListener('click', () => showToast('Contact details are placeholders for this project demo.'));
});

document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    searchInput.focus();
    document.querySelector('#library').scrollIntoView({ behavior: 'smooth' });
  }
});

if (window.lucide) lucide.createIcons();
