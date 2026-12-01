// Player logic isolated from UI. Handles HLS.js initialization,
// native HLS fallback (Safari), and cleanup.
import Hls from "hls.js";

export type PlayerEvents = {
  onError?: (message: string) => void;
  onReady?: () => void;
  onConnectionStatus?: (status: "offline" | "reconnecting" | null) => void;
  onQualityLevels?: (levels: QualityOption[]) => void;
  onResolutionChange?: (height: number | null) => void;
  onQualityError?: (message: string) => void;
};

export type QualityLevelSource = {
  width: number;
  height: number;
  bitrate: number;
};

export type QualityOption = {
  index: number;
  width: number;
  height: number;
  bitrate: number;
  label: string;
};

export function getQualityOptions(levels: readonly QualityLevelSource[]): QualityOption[] {
  const byHeight = new Map<number, QualityOption>();

  levels.forEach((level, index) => {
    if (!Number.isFinite(level.height) || level.height <= 0) return;

    const existing = byHeight.get(level.height);
    if (!existing || level.bitrate > existing.bitrate) {
      byHeight.set(level.height, {
        index,
        width: level.width,
        height: level.height,
        bitrate: level.bitrate,
        label: `${level.height}p`,
      });
    }
  });

  return [...byHeight.values()].sort((a, b) => a.height - b.height);
}

export type AttachedPlayer = {
  destroy: () => void;
  retry: () => boolean;
  selectQuality: (levelIndex: number | null) => boolean;
};

const MAX_NETWORK_RETRIES = 5;
const RETRY_BASE_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 8_000;

export function getNetworkRetryDelay(attempt: number): number | null {
  if (!Number.isInteger(attempt) || attempt < 0 || attempt >= MAX_NETWORK_RETRIES) return null;
  return Math.min(RETRY_BASE_DELAY_MS * 2 ** attempt, MAX_RETRY_DELAY_MS);
}

function watchNetwork(onOffline: () => void, onOnline: () => void): () => void {
  if (typeof window === "undefined") return () => {};

  window.addEventListener("offline", onOffline);
  window.addEventListener("online", onOnline);
  if (typeof navigator !== "undefined" && !navigator.onLine) onOffline();

  return () => {
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("online", onOnline);
  };
}

/**
 * Attach an HLS stream to a <video> element.
 *
 * - If the browser can natively play HLS (Safari / iOS), we simply set `src`.
 * - Otherwise, if hls.js is supported (MSE-based browsers), we instantiate
 *   Hls, load the manifest, and attach to the media element.
 * - Hls.js retries failed requests with backoff and recovers network/media errors.
 * - Connectivity changes resume loading at the current playback position.
 */
export function attachHlsStream(
  video: HTMLVideoElement,
  src: string,
  events: PlayerEvents = {},
): AttachedPlayer {
  // 1. Native HLS (Safari, iOS)
  if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = src;
    let destroyed = false;
    let hasLoaded = false;
    let resumePosition: number | null = null;
    let resumeAfterReconnect = false;

    const onLoaded = () => {
      if (resumePosition !== null) {
        const position = resumePosition;
        resumePosition = null;
        if (Number.isFinite(position)) video.currentTime = position;
        if (resumeAfterReconnect) video.play().catch(() => {});
        resumeAfterReconnect = false;
      } else if (!hasLoaded) {
        events.onReady?.();
      }
      hasLoaded = true;
      events.onResolutionChange?.(video.videoHeight || null);
    };
    const onResize = () => events.onResolutionChange?.(video.videoHeight || null);
    const onErr = () => {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        events.onConnectionStatus?.("offline");
        return;
      }

      const code = video.error?.code;
      if (code === MediaError.MEDIA_ERR_NETWORK) {
        events.onError?.("The stream connection failed. Check your internet and try again.");
      } else if (code === MediaError.MEDIA_ERR_DECODE) {
        events.onError?.("The video could not be decoded. Please retry playback.");
      } else if (code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
        events.onError?.("This video stream is unavailable in this browser.");
      } else {
        events.onError?.("Stream unavailable. Please try again.");
      }
    };

    const reloadAtCurrentPosition = (shouldResume: boolean) => {
      if (destroyed) return;
      resumePosition = video.currentTime;
      resumeAfterReconnect = shouldResume;
      video.load();
    };

    const cleanupNetwork = watchNetwork(
      () => {
        resumeAfterReconnect = !video.paused;
        events.onConnectionStatus?.("offline");
      },
      () => {
        events.onConnectionStatus?.("reconnecting");
        reloadAtCurrentPosition(resumeAfterReconnect);
      },
    );

    video.addEventListener("loadedmetadata", onLoaded);
    video.addEventListener("resize", onResize);
    video.addEventListener("error", onErr);
    return {
      retry: () => {
        reloadAtCurrentPosition(true);
        events.onConnectionStatus?.("reconnecting");
        return true;
      },
      selectQuality: () => false,
      destroy: () => {
        destroyed = true;
        cleanupNetwork();
        video.removeEventListener("loadedmetadata", onLoaded);
        video.removeEventListener("resize", onResize);
        video.removeEventListener("error", onErr);
        video.removeAttribute("src");
        video.load();
      },
    };
  }

  // 2. hls.js path (Chrome, Firefox, Edge, etc.)
  if (Hls.isSupported()) {
    const retryPolicy = {
      default: {
        maxTimeToFirstByteMs: 10_000,
        maxLoadTimeMs: 30_000,
        timeoutRetry: {
          maxNumRetry: 2,
          retryDelayMs: RETRY_BASE_DELAY_MS,
          maxRetryDelayMs: MAX_RETRY_DELAY_MS,
          backoff: "exponential" as const,
        },
        errorRetry: {
          maxNumRetry: 4,
          retryDelayMs: RETRY_BASE_DELAY_MS,
          maxRetryDelayMs: MAX_RETRY_DELAY_MS,
          backoff: "exponential" as const,
        },
      },
    };
    const hls = new Hls({
      enableWorker: true,
      lowLatencyMode: false,
      fragLoadPolicy: retryPolicy,
      playlistLoadPolicy: retryPolicy,
      manifestLoadPolicy: retryPolicy,
    });
    let destroyed = false;
    let retryCount = 0;
    let mediaRecoveryAttempts = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let resumeAfterReconnect = false;

    const clearRetryTimer = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const restartAtCurrentPosition = () => {
      if (destroyed) return;
      hls.loadSource(src);
      hls.startLoad(video.currentTime);
    };

    const scheduleNetworkRetry = () => {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        events.onConnectionStatus?.("offline");
        return;
      }

      const delay = getNetworkRetryDelay(retryCount);
      if (delay === null) {
        events.onError?.("Unable to reconnect. Check your connection and try again.");
        return;
      }

      retryCount += 1;
      events.onConnectionStatus?.("reconnecting");
      clearRetryTimer();
      retryTimer = setTimeout(() => {
        retryTimer = null;
        restartAtCurrentPosition();
      }, delay);
    };

    const onOffline = () => {
      resumeAfterReconnect = !video.paused;
      clearRetryTimer();
      hls.stopLoad();
      events.onConnectionStatus?.("offline");
    };
    const onOnline = () => {
      retryCount = 0;
      events.onConnectionStatus?.("reconnecting");
      restartAtCurrentPosition();
      if (resumeAfterReconnect && video.paused) video.play().catch(() => {});
    };
    const cleanupNetwork = watchNetwork(onOffline, onOnline);

    hls.loadSource(src);
    hls.attachMedia(video);

    const publishLevels = () => {
      events.onQualityLevels?.(getQualityOptions(hls.levels));
    };

    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      publishLevels();
      events.onReady?.();
    });
    hls.on(Hls.Events.LEVELS_UPDATED, publishLevels);
    hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
      const level = hls.levels[data.level];
      events.onResolutionChange?.(level?.height || null);
    });
    hls.on(Hls.Events.FRAG_BUFFERED, () => {
      retryCount = 0;
      mediaRecoveryAttempts = 0;
      events.onConnectionStatus?.(null);
      if (resumeAfterReconnect && video.paused) video.play().catch(() => {});
      resumeAfterReconnect = false;
    });

    hls.on(Hls.Events.ERROR, (_evt, data) => {
      if (data.details === "levelSwitchError" && !hls.autoLevelEnabled) {
        hls.nextLevel = -1;
        events.onQualityError?.("That quality is unavailable. Playback returned to Auto.");
        return;
      }

      if (!data.fatal) return;
      switch (data.type) {
        case Hls.ErrorTypes.NETWORK_ERROR:
          resumeAfterReconnect = resumeAfterReconnect || !video.paused;
          scheduleNetworkRetry();
          break;
        case Hls.ErrorTypes.MEDIA_ERROR:
          mediaRecoveryAttempts += 1;
          if (mediaRecoveryAttempts === 1) {
            hls.recoverMediaError();
          } else if (mediaRecoveryAttempts === 2) {
            hls.swapAudioCodec();
            hls.recoverMediaError();
          } else {
            events.onError?.("The video could not be decoded. Please retry playback.");
          }
          break;
        default:
          events.onError?.("The stream could not be loaded. Check your connection or try again later.");
      }
    });

    return {
      retry: () => {
        if (destroyed) return false;
        clearRetryTimer();
        retryCount = 0;
        mediaRecoveryAttempts = 0;
        resumeAfterReconnect = true;
        events.onConnectionStatus?.("reconnecting");
        restartAtCurrentPosition();
        return true;
      },
      selectQuality: (levelIndex) => {
        if (levelIndex === null) {
          hls.nextLevel = -1;
          return true;
        }

        const isAvailable = hls.levels.some(
          (level, index) => index === levelIndex && Number.isFinite(level.height) && level.height > 0,
        );
        if (!isAvailable) return false;

        try {
          // nextLevel changes at the next safe segment boundary without resetting playback.
          hls.nextLevel = levelIndex;
          return true;
        } catch {
          return false;
        }
      },
      destroy: () => {
        destroyed = true;
        clearRetryTimer();
        cleanupNetwork();
        hls.destroy();
      },
    };
  }

  // 3. No support at all
  events.onError?.("This browser cannot play HLS video streams.");
  return { retry: () => false, selectQuality: () => false, destroy: () => {} };
}
