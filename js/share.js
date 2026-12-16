import { sanitizeExternalUrl, supabase } from './config.js';

const SHARE_DB_NAME = 'kakshagram-share-db';
const SHARE_STORE_NAME = 'pending_shares';
const CLASS_DOCS_BUCKET = 'class-docs';

let pendingShareAfterUnlock = null;

export function setPendingShareAfterUnlock(payload) {
  pendingShareAfterUnlock = payload || null;
}

export function getPendingShareAfterUnlock() {
  return pendingShareAfterUnlock;
}

export function clearPendingShareAfterUnlock() {
  pendingShareAfterUnlock = null;
}

function openShareDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE_NAME)) {
        db.createObjectStore(SHARE_STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function consumePendingSharePayload() {
  try {
    const db = await openShareDb();
    if (!db) return null;

    return await new Promise((resolve) => {
      const tx = db.transaction(SHARE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(SHARE_STORE_NAME);
      const getReq = store.get('latest');
      let record = null;

      getReq.onsuccess = () => {
        record = getReq.result || null;
        if (record) {
          store.delete('latest');
        }
      };

      tx.oncomplete = () => {
        db.close();
        resolve(record);
      };
      tx.onerror = () => {
        db.close();
        resolve(null);
      };
    });
  } catch {
    return null;
  }
}

export function cleanShareUrlQuery() {
  try {
    const url = new URL(window.location.href);
    const hadShareParams =
      url.searchParams.has('receiving-file-share') ||
      url.searchParams.has('share-error') ||
      url.searchParams.has('share-target');
    if (!hadShareParams) return false;

    const hadError = url.searchParams.has('share-error');
    url.searchParams.delete('receiving-file-share');
    url.searchParams.delete('share-error');
    url.searchParams.delete('share-target');
    const cleanTarget = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState({}, document.title, cleanTarget);
    return { hadShareParams: true, hadError };
  } catch {
    return { hadShareParams: false, hadError: false };
  }
}

export function cleanFilenameToTitle(rawName) {
  const name = String(rawName || '').trim();
  if (!name) return '';
  const withoutExt = name.replace(/\.[^./\\]{1,8}$/, '');
  return withoutExt
    .replace(/[_+]+/g, ' ')
    .replace(/\s*-\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractShareableFile(entry) {
  if (!entry) return null;
  if (entry instanceof File) return entry;
  const blob = entry.file || entry.blob || entry;
  if (!blob || typeof blob.size !== 'number' || blob.size <= 0) return null;
  const name = String(entry.name || blob.name || 'shared-document');
  const type = String(entry.type || blob.type || '');
  try {
    return new File([blob], name, {
      type: type || 'application/octet-stream',
      lastModified: entry.lastModified || Date.now()
    });
  } catch {
    return blob;
  }
}

export function getCtaLabelForSharedFile(fileName = '', mimeType = '') {
  const lowerName = String(fileName).toLowerCase();
  const lowerType = String(mimeType).toLowerCase();
  if (lowerType.includes('pdf') || lowerName.endsWith('.pdf')) return 'View PDF';
  if (lowerType.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(lowerName)) return 'View Image';
  if (/\.(ppt|pptx)$/i.test(lowerName) || lowerType.includes('presentation')) return 'Open Slides';
  if (/\.(xls|xlsx)$/i.test(lowerName) || lowerType.includes('spreadsheet') || lowerType.includes('excel')) {
    return 'Open Sheet';
  }
  return 'Open Document';
}

export function isImageSharedFile(fileName = '', mimeType = '') {
  const lowerName = String(fileName).toLowerCase();
  const lowerType = String(mimeType).toLowerCase();
  return lowerType.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(lowerName);
}

export async function uploadSharedFileToClassDocs(file) {
  if (!supabase) throw new Error('Supabase client is not configured.');
  if (!file || typeof file.size !== 'number' || file.size <= 0) {
    throw new Error('Selected file is empty or invalid.');
  }

  const rawName = String(file.name || 'shared-document');
  const safeFileName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_') || 'shared_document';
  const storagePath = `${Date.now()}_${safeFileName}`;

  const { error } = await supabase.storage.from(CLASS_DOCS_BUCKET).upload(storagePath, file, {
    cacheControl: '3600',
    upsert: false,
    contentType: file.type || undefined
  });

  if (error) {
    throw error;
  }

  const { data: publicData } = supabase.storage.from(CLASS_DOCS_BUCKET).getPublicUrl(storagePath);
  const publicUrl = sanitizeExternalUrl(publicData?.publicUrl || '');
  if (!publicUrl) {
    throw new Error('Could not resolve public URL for uploaded document.');
  }

  return {
    publicUrl,
    storagePath,
    fileName: rawName,
    isImage: isImageSharedFile(rawName, file.type),
    suggestedCtaLabel: getCtaLabelForSharedFile(rawName, file.type)
  };
}
