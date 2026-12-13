/* ==========================================================================
   本機便箋手帳 — 雙層舞台全螢幕大圖燈箱
   架構：外層 Pan/Zoom，內層 Rotation，確保旋轉 90°/270° 後拖曳方向永不反向
   ========================================================================== */
(function (root) {
  'use strict';

  const CONFIG = root.KeepNotesConfig;
  const DOMAIN = root.KeepNotesDomain;
  const IMAGES = root.KeepNotesImages;

  class ImageLightbox {
    constructor(elements) {
      this.el = elements;
      this.items = [];
      this.index = 0;
      this.resolveBlob = null;
      this.urlPool = new IMAGES.ImageUrlPool();
      this.currentBlob = null;
      this.currentMeta = null;

      this.zoom = 1;
      this.panX = 0;
      this.panY = 0;
      this.rotation = 0;

      this.isPanning = false;
      this.panMoved = false;
      this.panStartX = 0;
      this.panStartY = 0;
      this.panOriginX = 0;
      this.panOriginY = 0;
      this.backdropDown = false;
      this.loadToken = 0;

      this._bindEvents();
    }

    isOpen() {
      return !this.el.modal.classList.contains('hidden');
    }

    _bindEvents() {
      const { el } = this;

      el.closeBtn.addEventListener('click', () => this.close());
      el.prevBtn.addEventListener('click', () => this.step(-1));
      el.nextBtn.addEventListener('click', () => this.step(1));
      el.zoomInBtn.addEventListener('click', () => this.adjustZoom(CONFIG.LIGHTBOX.zoomStep));
      el.zoomOutBtn.addEventListener('click', () => this.adjustZoom(-CONFIG.LIGHTBOX.zoomStep));
      el.fitBtn.addEventListener('click', () => this.resetView());
      el.rotateLeftBtn.addEventListener('click', () => this.rotate(-90));
      el.rotateRightBtn.addEventListener('click', () => this.rotate(90));
      el.downloadBtn.addEventListener('click', () => this.downloadCurrent());

      el.thumbStrip.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-lb-index]');
        if (!btn) return;
        const idx = Number(btn.getAttribute('data-lb-index'));
        if (Number.isInteger(idx)) {
          this.showIndex(idx);
        }
      });

      el.viewport.addEventListener('wheel', (event) => {
        if (!this.isOpen()) return;
        event.preventDefault();
        const delta = event.deltaY < 0 ? CONFIG.LIGHTBOX.zoomStep : -CONFIG.LIGHTBOX.zoomStep;
        this.adjustZoom(delta);
      }, { passive: false });

      el.viewport.addEventListener('pointerdown', (event) => {
        if (!this.isOpen()) return;
        if (event.target.closest('button')) return;
        this.backdropDown = event.target === el.viewport;
        this.isPanning = true;
        this.panMoved = false;
        this.panStartX = event.clientX;
        this.panStartY = event.clientY;
        this.panOriginX = this.panX;
        this.panOriginY = this.panY;
        el.viewport.classList.add('is-panning');
        try {
          el.viewport.setPointerCapture(event.pointerId);
        } catch {
          // 忽略部分不支援 capture 的模擬指標
        }
      });

      el.viewport.addEventListener('pointermove', (event) => {
        if (!this.isPanning) return;
        const dx = event.clientX - this.panStartX;
        const dy = event.clientY - this.panStartY;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
          this.panMoved = true;
        }
        this.panX = this.panOriginX + dx;
        this.panY = this.panOriginY + dy;
        this._applyTransform();
      });

      const endPan = (event) => {
        if (!this.isPanning) return;
        const shouldClose = this.backdropDown && !this.panMoved && event && event.target === el.viewport;
        this.isPanning = false;
        this.backdropDown = false;
        el.viewport.classList.remove('is-panning');
        if (shouldClose) {
          this.close();
        }
      };

      el.viewport.addEventListener('pointerup', endPan);
      el.viewport.addEventListener('pointercancel', () => {
        this.isPanning = false;
        this.backdropDown = false;
        el.viewport.classList.remove('is-panning');
      });

      el.viewport.addEventListener('dblclick', (event) => {
        if (event.target.closest('button')) return;
        if (this.zoom === 1 && this.panX === 0 && this.panY === 0) {
          this.setZoom(2);
        } else {
          this.resetView();
        }
      });

      document.addEventListener('keydown', (event) => {
        if (!this.isOpen()) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          this.close();
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          this.step(-1);
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          this.step(1);
        } else if (event.key === '+' || event.key === '=') {
          event.preventDefault();
          this.adjustZoom(CONFIG.LIGHTBOX.zoomStep);
        } else if (event.key === '-') {
          event.preventDefault();
          this.adjustZoom(-CONFIG.LIGHTBOX.zoomStep);
        } else if (event.key === '0') {
          event.preventDefault();
          this.resetView();
        } else if (event.key === 'r' || event.key === 'R') {
          event.preventDefault();
          this.rotate(90);
        }
      });
    }

    async open(items, startIndex, resolveBlobFn) {
      if (!Array.isArray(items) || items.length === 0) return;
      this.items = items.slice();
      this.resolveBlob = resolveBlobFn;
      this.index = Math.max(0, Math.min(startIndex || 0, this.items.length - 1));

      this.el.modal.classList.remove('hidden');
      document.body.classList.add('modal-open');

      await this._renderThumbStrip();
      await this.showIndex(this.index);
      this.el.closeBtn.focus();
    }

    close() {
      if (!this.isOpen()) return;
      this.loadToken += 1;
      this.el.modal.classList.add('hidden');
      this.el.img.removeAttribute('src');
      this.el.thumbStrip.textContent = '';
      this.urlPool.revokeAll();
      this.currentBlob = null;
      this.currentMeta = null;
      this.items = [];
      if (!document.querySelector('.modal-backdrop:not(.hidden)')) {
        document.body.classList.remove('modal-open');
      }
    }

    step(delta) {
      if (this.items.length <= 1) return;
      const next = (this.index + delta + this.items.length) % this.items.length;
      this.showIndex(next);
    }

    resetView() {
      this.zoom = 1;
      this.panX = 0;
      this.panY = 0;
      this.rotation = 0;
      this._applyTransform();
    }

    setZoom(nextZoom) {
      const clamped = Math.max(CONFIG.LIGHTBOX.minZoom, Math.min(CONFIG.LIGHTBOX.maxZoom, nextZoom));
      this.zoom = Math.round(clamped * 100) / 100;
      this._applyTransform();
    }

    adjustZoom(delta) {
      this.setZoom(this.zoom + delta);
    }

    rotate(deltaDeg) {
      this.rotation = (this.rotation + deltaDeg) % 360;
      this._applyTransform();
    }

    _applyTransform() {
      this.el.panZoomLayer.style.transform =
        'translate(' + this.panX + 'px, ' + this.panY + 'px) scale(' + this.zoom + ')';
      this.el.rotateLayer.style.transform = 'rotate(' + this.rotation + 'deg)';
      this.el.zoomLabel.textContent = Math.round(this.zoom * 100) + '%';
    }

    async _renderThumbStrip() {
      const strip = this.el.thumbStrip;
      strip.textContent = '';
      if (this.items.length <= 1) {
        strip.classList.add('hidden');
        this.el.prevBtn.classList.add('hidden');
        this.el.nextBtn.classList.add('hidden');
        return;
      }

      strip.classList.remove('hidden');
      this.el.prevBtn.classList.remove('hidden');
      this.el.nextBtn.classList.remove('hidden');

      for (let i = 0; i < this.items.length; i += 1) {
        const item = this.items[i];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'lb-strip-item';
        btn.setAttribute('data-lb-index', String(i));
        btn.setAttribute('aria-label', '切換至第 ' + (i + 1) + ' 張圖片');

        const img = document.createElement('img');
        img.alt = item.name || ('圖片 ' + (i + 1));
        btn.appendChild(img);
        strip.appendChild(btn);

        try {
          const resolved = await this.resolveBlob(item);
          const thumbBlob = resolved && (resolved.thumbBlob || resolved.blob);
          if (thumbBlob && this.isOpen()) {
            img.src = this.urlPool.getOrCreate('strip:' + item.id, thumbBlob);
          }
        } catch {
          // 單張縮圖讀取失敗不影響其他圖片預覽
        }
      }
    }

    async showIndex(idx) {
      if (idx < 0 || idx >= this.items.length) return;
      this.index = idx;
      const token = ++this.loadToken;
      const item = this.items[idx];
      this.currentMeta = item;
      this.resetView();

      this.el.counter.textContent = (idx + 1) + ' / ' + this.items.length;
      this.el.title.textContent = item.name || '未命名圖片';
      const dimText = item.width && item.height ? item.width + ' × ' + item.height : '';
      const sizeText = item.size ? DOMAIN.formatBytes(item.size) : '';
      this.el.meta.textContent = [dimText, sizeText].filter(Boolean).join(' · ');

      const stripButtons = this.el.thumbStrip.querySelectorAll('.lb-strip-item');
      stripButtons.forEach((btn, i) => {
        btn.classList.toggle('is-active', i === idx);
      });

      const resolved = await this.resolveBlob(item);
      if (token !== this.loadToken || !this.isOpen()) return;
      const blob = resolved && (resolved.blob || resolved.thumbBlob);
      this.currentBlob = blob || null;
      if (blob) {
        const url = this.urlPool.getOrCreate('full:' + item.id, blob);
        this.el.img.src = url;
        this.el.img.alt = item.name || '預覽大圖';
      }
    }

    downloadCurrent() {
      if (!this.currentBlob || !this.currentMeta) return;
      const url = URL.createObjectURL(this.currentBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = this.currentMeta.name || 'image.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  root.KeepNotesLightbox = ImageLightbox;
})(typeof globalThis !== 'undefined' ? globalThis : window);
