const campaign = document.querySelector<HTMLDialogElement>(
  '[data-event-campaign]',
);
if (campaign && typeof campaign.showModal === 'function') {
  const { eventCampaign, version, delay, frequency, until } = campaign.dataset;
  const key = 'lokka-event:' + frequency + ':' + eventCampaign;
  const jakartaDay = (timestamp: number) =>
    Math.floor((timestamp + 7 * 3600000) / 86400000);
  const getStorage = () =>
    frequency === 'session' ? window.sessionStorage : window.localStorage;
  function eligible() {
    if (until && Date.now() > Number(until)) return false;
    if (frequency === 'always') return true;
    try {
      const old = JSON.parse(getStorage().getItem(key) ?? 'null') as {
        version?: string;
        shownAt?: number;
      } | null;
      if (!old || old.version !== version || typeof old.shownAt !== 'number')
        return true;
      return (
        frequency === 'day' &&
        jakartaDay(old.shownAt) !== jakartaDay(Date.now())
      );
    } catch {
      return false;
    }
  }
  function remember() {
    if (frequency === 'always') return;
    try {
      getStorage().setItem(
        key,
        JSON.stringify({ version, shownAt: Date.now() }),
      );
    } catch {
      // Storage can be disabled or become unavailable while the dialog is open.
    }
  }
  const video = campaign.querySelector('video');
  let previousFocus: HTMLElement | null = null;
  const open = () => {
    if (
      !eligible() ||
      document.visibilityState !== 'visible' ||
      document.querySelector(
        '[data-menu-toggle][aria-expanded="true"], dialog[open]',
      )
    )
      return;
    previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    campaign.showModal();
    remember();
    const media = campaign.querySelector<HTMLVideoElement | HTMLImageElement>(
      '[data-event-src]',
    );
    if (video) video.preload = 'metadata';
    if (media?.dataset.eventSrc) media.src = media.dataset.eventSrc;
    if (
      video &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      video.muted = true;
      void video.play().catch(() => {});
    }
  };
  const schedule = () => window.setTimeout(open, Number(delay) * 1000);
  if (document.readyState === 'complete') schedule();
  else window.addEventListener('load', schedule, { once: true });
  campaign.addEventListener('close', () => {
    video?.pause();
    remember();
    previousFocus?.focus({ preventScroll: true });
  });
  window.addEventListener('pagehide', () => {
    if (campaign.open) campaign.close();
  });
  campaign.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const first = campaign.querySelector('button');
    const last = campaign.querySelector('a');
    if (event.shiftKey && document.activeElement === first && last) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last && first) {
      event.preventDefault();
      first.focus();
    }
  });
}
