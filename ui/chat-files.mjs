export const acceptedChatFiles = '.jpg,.jpeg,.png,.webp,.txt,.md,.csv,.tsv,.json,.log,.pdf,.docx,.xlsx';

export async function localImagePreview(file, edge = 256, crop = false) {
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const size = Math.min(image.width, image.height);
    if (crop) {
      canvas.width = canvas.height = edge;
      ctx.drawImage(image, (image.width - size) / 2, (image.height - size) / 2, size, size, 0, 0, edge, edge);
    } else {
      const scale = Math.min(1, edge / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    }
    return canvas.toDataURL('image/jpeg', 0.78);
  } finally { image.close(); }
}

export function chatAttachmentMetadata(items) {
  return items.map(({ kind, name, preview }) => ({ kind, name, preview }));
}

function fileIcon(name) {
  const extension = name.split('.').at(-1);
  return extension !== name ? extension.slice(0, 4).toUpperCase() : '文件';
}

function stackMarkup(photos, escape, action, index) {
  const layers = photos.slice(0, 3).map(({ preview, name }) =>
    `<img src="${escape(preview)}" alt="" draggable="false" title="${escape(name)}">`).join('');
  return `<button type="button" class="chat-photo-stack" data-action="${action}" data-message-index="${index}" aria-label="查看 ${photos.length} 张图片">
    ${layers}${photos.length > 1 ? `<span>${photos.length} 张</span>` : ''}</button>`;
}

export function chatAttachmentsMarkup(items, escape, { draft = false, index = 0, enrollment = false, pending = false } = {}) {
  if (!items?.length) return '';
  const photos = items.filter(({ kind, preview }) => kind === 'image' && preview);
  const chips = items.filter(({ kind, preview }) => draft || kind !== 'image' || !preview).map(({ id, name, kind }) =>
    `<span class="chat-file-chip" title="${escape(name)}"><i aria-hidden="true">${kind === 'image' ? '图' : escape(fileIcon(name))}</i>
      <span>${escape(name)}</span>${draft ? `<button type="button" data-action="chat-remove-file" data-file="${escape(id)}" aria-label="移除 ${escape(name)}">×</button>` : ''}</span>`).join('');
  const previewAction = enrollment ? 'chat-enrollment-gallery' : pending ? 'chat-pending-gallery' :
    draft ? 'chat-draft-gallery' : 'chat-message-gallery';
  return `<div class="chat-files">${photos.length ? stackMarkup(photos, escape, previewAction, index) : ''}${chips}</div>`;
}

export function mountChatGallery() {
  const gallery = document.createElement('dialog');
  gallery.className = 'chat-gallery';
  gallery.setAttribute('aria-label', '图片查看器');
  gallery.innerHTML = `<header><p class="chat-gallery-name"></p><span class="chat-gallery-count" aria-live="polite"></span>
    <button type="button" class="button" data-gallery="close" aria-label="关闭图片查看器">×</button></header>
    <div class="chat-gallery-stage"><button type="button" class="button" data-gallery="previous" aria-label="上一张">‹</button>
    <img draggable="false" alt=""><button type="button" class="button" data-gallery="next" aria-label="下一张">›</button></div>
    <div class="chat-gallery-thumbs" aria-label="图片缩略图"></div>`;
  document.body.append(gallery);
  let photos = [];
  let index = 0;
  let opener;
  const mainImage = gallery.querySelector('.chat-gallery-stage img');
  const strip = gallery.querySelector('.chat-gallery-thumbs');
  const urls = new Map();

  function select(position) {
    if (position < 0 || position >= photos.length) return;
    index = position;
    const photo = photos[index];
    if (photo.file && !urls.has(photo)) urls.set(photo, URL.createObjectURL(photo.file));
    mainImage.src = photo.preview;
    if (urls.has(photo)) {
      const original = new Image();
      original.src = urls.get(photo);
      void original.decode().then(() => {
        if (photos[index] === photo && gallery.open) mainImage.src = original.src;
      }).catch(() => {});
    }
    mainImage.alt = photo.name;
    mainImage.classList.remove('zoomed');
    gallery.querySelector('.chat-gallery-name').textContent = photo.name;
    gallery.querySelector('.chat-gallery-count').textContent = `${index + 1} / ${photos.length}`;
    gallery.querySelector('[data-gallery=previous]').disabled = index === 0;
    gallery.querySelector('[data-gallery=next]').disabled = index === photos.length - 1;
    for (const button of strip.children) button.setAttribute('aria-current', String(Number(button.dataset.index) === index));
  }
  gallery.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.gallery === 'close') gallery.close();
    else if (button.dataset.gallery === 'previous') select(index - 1);
    else if (button.dataset.gallery === 'next') select(index + 1);
    else if (button.dataset.index !== undefined) select(Number(button.dataset.index));
  });
  gallery.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    select(index + (event.key === 'ArrowLeft' ? -1 : 1));
  });
  mainImage.addEventListener('dblclick', () => mainImage.classList.toggle('zoomed'));
  gallery.addEventListener('close', () => {
    mainImage.removeAttribute('src');
    strip.replaceChildren();
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();
    photos = [];
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  });

  return {
    close: () => { if (gallery.open) gallery.close(); },
    open(items, source) {
      photos = items.filter(({ kind, preview }) => kind === 'image' && preview);
      if (!photos.length) return;
      opener = source;
      strip.replaceChildren(...photos.map(({ preview, name }, i) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.index = String(i);
        button.setAttribute('aria-label', `查看第 ${i + 1} 张 ${name}`);
        const image = document.createElement('img');
        image.alt = '';
        image.src = preview;
        button.append(image);
        return button;
      }));
      select(0);
      gallery.showModal();
    },
  };
}
