import { useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  Captions,
  FastForward,
  LockKeyhole,
  LockKeyholeOpen,
  Maximize,
  Minimize,
  Pause,
  Play,
  Rewind,
  Settings2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { attachHlsStream, type AttachedPlayer, type QualityOption } from "@/lib/player";

type Props = {
  src: string;
  title: string;
  autoPlay?: boolean;
  initialTime?: number;
  onProgress?: (currentTime: number, duration: number) => void;
};

type CaptionOption = {
  index: number;
  label: string;
};

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = Math.floor(seconds % 60).toString().padStart(2, "0");
  return hours > 0
    ? `${hours}:${minutes.toString().padStart(2, "0")}:${remainingSeconds}`
    : `${minutes}:${remainingSeconds}`;
}

function getBufferedPercent(video: HTMLVideoElement, videoDuration: number): number {
  if (!Number.isFinite(videoDuration) || videoDuration <= 0) return 0;
  let bufferedEnd = 0;
  for (let index = 0; index < video.buffered.length; index += 1) {
    bufferedEnd = Math.max(bufferedEnd, video.buffered.end(index));
  }
  return Math.min(100, (bufferedEnd / videoDuration) * 100);
}

export function VideoPlayer({
  src,
  title,
  autoPlay = true,
  initialTime,
  onProgress,
}: Props) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playerRef = useRef<AttachedPlayer | null>(null);
  const connectionStatusRef = useRef<"offline" | "reconnecting" | null>(null);

  const [loading, setLoading] = useState(true);
  const [buffering, setBuffering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPercent, setBufferedPercent] = useState(0);
  const [qualityOptions, setQualityOptions] = useState<QualityOption[]>([]);
  const [qualityOptionsReady, setQualityOptionsReady] = useState(false);
  const [selectedQuality, setSelectedQuality] = useState("auto");
  const [activeResolution, setActiveResolution] = useState<number | null>(null);
  const [qualityError, setQualityError] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<"offline" | "reconnecting" | null>(null);
  const [playbackRate, setPlaybackRate] = useState("1");
  const [captionOptions, setCaptionOptions] = useState<CaptionOption[]>([]);
  const [selectedCaption, setSelectedCaption] = useState("off");
  const [locked, setLocked] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Attach HLS on mount or source change; the player helper handles native Safari HLS and cleanup.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    setLoading(true);
    setError(null);
    setQualityOptions([]);
    setQualityOptionsReady(false);
    setSelectedQuality("auto");
    setActiveResolution(null);
    setQualityError(null);
    setBufferedPercent(0);
    connectionStatusRef.current = null;
    setConnectionStatus(null);

    const attached = attachHlsStream(video, src, {
      onQualityLevels: (levels) => {
        setQualityOptions(levels);
        setQualityOptionsReady(true);
      },
      onResolutionChange: setActiveResolution,
      onConnectionStatus: (status) => {
        connectionStatusRef.current = status;
        if (status) setError(null);
        setConnectionStatus(status);
      },
      onQualityError: (message) => {
        setSelectedQuality("auto");
        setQualityError(message);
      },
      onReady: () => {
        setLoading(false);
        setQualityOptionsReady(true);
        if (initialTime && initialTime > 3 && Number.isFinite(initialTime)) {
          try {
            video.currentTime = initialTime;
          } catch {
            // Some streams do not expose a seekable range until their first segment arrives.
          }
        }
        if (autoPlay) {
          video.muted = true;
          video.play().catch(() => {
            // The browser may block autoplay; the visible Play control remains available.
          });
        }
      },
      onError: (message) => {
        setError(message);
        setLoading(false);
        connectionStatusRef.current = null;
        setConnectionStatus(null);
      },
    });
    playerRef.current = attached;

    return () => {
      if (playerRef.current === attached) playerRef.current = null;
      attached.destroy();
    };
  }, [src, autoPlay, initialTime]);

  // Apply speed changes directly to the existing media element without rebuilding HLS.
  useEffect(() => {
    const video = videoRef.current;
    if (video) video.playbackRate = Number(playbackRate);
  }, [playbackRate]);

  // Reflect media events in the controls, buffer meter, captions list, and saved progress.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    let lastProgressUpdate = 0;
    let lastMediaTime = video.currentTime;

    const refreshBuffered = () => setBufferedPercent(getBufferedPercent(video, video.duration));
    const onTime = () => {
      const nextMediaTime = video.currentTime;
      setCurrentTime(nextMediaTime);
      refreshBuffered();
      if (
        connectionStatusRef.current === "reconnecting" &&
        (typeof navigator === "undefined" || navigator.onLine) &&
        nextMediaTime > lastMediaTime + 0.05
      ) {
        connectionStatusRef.current = null;
        setConnectionStatus(null);
      }
      lastMediaTime = nextMediaTime;
      const now = Date.now();
      if (onProgress && now - lastProgressUpdate > 1000) {
        lastProgressUpdate = now;
        onProgress(video.currentTime, video.duration);
      }
    };
    const onDuration = () => {
      setDuration(video.duration);
      refreshBuffered();
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onWaiting = () => setBuffering(true);
    const onPlaying = () => setBuffering(false);
    const onError = () => {
      if (connectionStatusRef.current) return;
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        connectionStatusRef.current = "offline";
        setConnectionStatus("offline");
        return;
      }
      setError("Stream unavailable. Please retry playback.");
    };
    const refreshCaptionOptions = () => {
      const tracks = Array.from(video.textTracks);
      const options = tracks.flatMap((track, index) => {
        if (track.kind !== "captions" && track.kind !== "subtitles") return [];
        return [{
          index,
          label: track.label.trim() || track.language || `Caption ${index + 1}`,
        }];
      });
      setCaptionOptions(options);
      const activeTrack = tracks.findIndex(
        (track) => (track.kind === "captions" || track.kind === "subtitles") && track.mode === "showing",
      );
      setSelectedCaption(activeTrack >= 0 ? String(activeTrack) : "off");
    };
    const onTrackListChange = () => refreshCaptionOptions();

    video.addEventListener("timeupdate", onTime);
    video.addEventListener("durationchange", onDuration);
    video.addEventListener("loadedmetadata", onDuration);
    video.addEventListener("progress", refreshBuffered);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("playing", onPlaying);
    video.addEventListener("error", onError);
    video.addEventListener("loadedmetadata", refreshCaptionOptions);
    video.textTracks.addEventListener("addtrack", onTrackListChange);
    video.textTracks.addEventListener("removetrack", onTrackListChange);
    video.textTracks.addEventListener("change", onTrackListChange);
    refreshCaptionOptions();

    return () => {
      video.removeEventListener("timeupdate", onTime);
      video.removeEventListener("durationchange", onDuration);
      video.removeEventListener("loadedmetadata", onDuration);
      video.removeEventListener("progress", refreshBuffered);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("error", onError);
      video.removeEventListener("loadedmetadata", refreshCaptionOptions);
      video.textTracks.removeEventListener("addtrack", onTrackListChange);
      video.textTracks.removeEventListener("removetrack", onTrackListChange);
      video.textTracks.removeEventListener("change", onTrackListChange);
    };
  }, [onProgress]);

  useEffect(() => {
    const onFullscreenChange = () => {
      const isPlayerFullscreen = document.fullscreenElement === shellRef.current;
      setIsFullscreen(isPlayerFullscreen);
      if (!document.fullscreenElement && "orientation" in screen) {
        screen.orientation.unlock();
      }
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play().catch(() => setError("Playback could not start. Please try again."));
    else video.pause();
  };

  const seekTo = (nextTime: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration)) return;
    video.currentTime = Math.max(0, Math.min(video.duration, nextTime));
    setCurrentTime(video.currentTime);
  };

  const onSeek = (event: ChangeEvent<HTMLInputElement>) => seekTo(Number(event.target.value));

  const selectQuality = (value: string) => {
    const levelIndex = value === "auto" ? null : Number(value);
    if (playerRef.current?.selectQuality(levelIndex)) {
      setSelectedQuality(value);
      setQualityError(null);
    } else {
      setSelectedQuality("auto");
      setQualityError("That quality is no longer available. Playback returned to Auto.");
    }
  };

  const selectCaption = (value: string) => {
    const video = videoRef.current;
    if (!video) return;
    const selectedIndex = value === "off" ? -1 : Number(value);
    for (let index = 0; index < video.textTracks.length; index += 1) {
      const track = video.textTracks.item(index);
      if (!track || (track.kind !== "captions" && track.kind !== "subtitles")) continue;
      track.mode = index === selectedIndex ? "showing" : "disabled";
    }
    setSelectedCaption(value);
  };

  const retryPlayback = () => {
    if (playerRef.current?.retry()) {
      setError(null);
      setLoading(false);
      connectionStatusRef.current = "reconnecting";
      setConnectionStatus("reconnecting");
    }
  };

  const toggleLock = () => {
    setSettingsOpen(false);
    setLocked((value) => !value);
  };

  const toggleFullscreen = async () => {
    const shell = shellRef.current;
    if (!shell) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      if (shell.requestFullscreen) {
        await shell.requestFullscreen();
        if (window.matchMedia("(max-width: 768px)").matches) {
          try {
            await screen.orientation.lock("landscape");
          } catch {
            // Orientation lock is unavailable or denied on some mobile browsers.
          }
        }
        return;
      }
      const legacyVideo = videoRef.current as (HTMLVideoElement & {
        webkitEnterFullscreen?: () => void;
      }) | null;
      legacyVideo?.webkitEnterFullscreen?.();
    } catch {
      // Keep playback available when the browser blocks fullscreen.
    }
  };

  const connectionMessage = connectionStatus === "offline"
    ? "Connection lost. Waiting for network…"
    : "Reconnecting to stream…";
  const playedPercent = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div
      ref={shellRef}
      className="video-player-shell mx-auto w-full max-w-[960px] overflow-hidden bg-background text-foreground"
    >
      <div className="video-player-stage group relative aspect-video w-full bg-background">
        <video
          ref={videoRef}
          playsInline
          controls={false}
          className="h-full w-full object-contain"
        />

        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-4 bg-gradient-to-b from-background/90 to-transparent px-4 py-3 sm:px-6 sm:py-5">
          <div className="min-w-0">
            <p className="text-[0.65rem] font-semibold uppercase text-muted-foreground">Now playing</p>
            <h2 className="truncate text-sm font-semibold text-foreground sm:text-base">{title}</h2>
          </div>
          {activeResolution && !error && (
            <span className="shrink-0 rounded-sm bg-background/80 px-2 py-1 text-xs font-semibold text-foreground">
              {activeResolution}p
            </span>
          )}
        </div>

        {loading && !error && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-background/40 text-sm font-medium text-foreground" role="status" aria-live="polite">
            Loading stream…
          </div>
        )}
        {connectionStatus && !error && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-background/85 px-4 text-center text-foreground" role="status" aria-live="polite">
            <p>{connectionMessage}</p>
            <Button variant="secondary" size="sm" onClick={retryPlayback}>Retry now</Button>
          </div>
        )}
        {buffering && !loading && !error && !connectionStatus && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-background/25 text-sm font-medium text-foreground" role="status" aria-live="polite">
            Buffering…
          </div>
        )}
        {error && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-background/90 px-4 text-center text-foreground" role="alert">
            <p>{error}</p>
            <Button variant="secondary" size="sm" onClick={retryPlayback}>Retry</Button>
          </div>
        )}

        {locked && !error && !connectionStatus && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-background/10">
            <Button
              variant="secondary"
              size="icon"
              className="h-12 w-12 rounded-full shadow-lg"
              onClick={toggleLock}
              aria-label="Unlock playback controls"
              title="Unlock playback controls"
            >
              <LockKeyholeOpen className="h-5 w-5" aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>

      {!error && !locked && (
        <div className="video-player-controls space-y-2 bg-background px-3 pb-3 pt-2 sm:px-5 sm:pb-4">
          <div className="group/seek relative flex h-5 items-center">
            <div className="absolute inset-x-0 h-1 overflow-hidden rounded-full bg-foreground/20">
              <div className="absolute inset-y-0 left-0 bg-foreground/40" style={{ width: `${bufferedPercent}%` }} />
              <div className="absolute inset-y-0 left-0 bg-primary" style={{ width: `${playedPercent}%` }} />
            </div>
            <input
              type="range"
              min={0}
              max={Number.isFinite(duration) ? duration : 0}
              step={0.1}
              value={Math.min(currentTime, duration || 0)}
              onChange={onSeek}
              disabled={!duration || loading}
              aria-label="Seek video"
              aria-valuetext={`${formatTime(currentTime)} of ${formatTime(duration)}`}
              className="video-progress-input absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <div className="flex min-w-0 items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 shrink-0"
                onClick={togglePlay}
                disabled={loading}
                aria-label={playing ? "Pause" : "Play"}
                title={playing ? "Pause" : "Play"}
              >
                {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 shrink-0"
                onClick={() => seekTo(currentTime - 10)}
                disabled={loading || !duration}
                aria-label="Back 10 seconds"
                title="Back 10 seconds"
              >
                <Rewind aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 shrink-0"
                onClick={() => seekTo(currentTime + 10)}
                disabled={loading || !duration}
                aria-label="Forward 10 seconds"
                title="Forward 10 seconds"
              >
                <FastForward aria-hidden="true" />
              </Button>
              <span className="ml-1 whitespace-nowrap text-xs tabular-nums text-muted-foreground sm:ml-2 sm:text-sm">
                {formatTime(currentTime)} <span className="text-foreground/40">/</span> {formatTime(duration)}
              </span>
            </div>

            <div className="ml-auto flex items-center gap-1">
              <Popover open={settingsOpen} onOpenChange={setSettingsOpen}>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9"
                    aria-label="Playback settings"
                    title="Playback settings"
                  >
                    <Settings2 aria-hidden="true" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" side="top" className="w-[min(20rem,calc(100vw-2rem))] space-y-4 border-border bg-popover/95 p-4 text-popover-foreground shadow-xl backdrop-blur-xl">
                  <h3 className="text-sm font-semibold">Playback settings</h3>
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-sm">Quality</span>
                      <Select value={selectedQuality} onValueChange={selectQuality} disabled={qualityOptions.length === 0}>
                        <SelectTrigger className="h-8 w-28" aria-label="Video quality">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="auto">Auto</SelectItem>
                          {qualityOptions.map((quality) => (
                            <SelectItem key={`${quality.height}-${quality.index}`} value={String(quality.index)}>
                              {quality.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {qualityOptions.length === 0 && (
                      <p className="-mt-2 text-right text-xs text-muted-foreground">
                        {qualityOptionsReady ? "Automatic quality is managed by this browser." : "Checking available levels…"}
                      </p>
                    )}

                    <div className="flex items-center justify-between gap-3">
                      <span className="text-sm">Playback speed</span>
                      <Select value={playbackRate} onValueChange={setPlaybackRate}>
                        <SelectTrigger className="h-8 w-28" aria-label="Playback speed">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="0.75">0.75×</SelectItem>
                          <SelectItem value="1">1×</SelectItem>
                          <SelectItem value="1.25">1.25×</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <span className="inline-flex items-center gap-2 text-sm">
                        <Captions className="h-4 w-4" aria-hidden="true" /> Captions
                      </span>
                      <Select value={selectedCaption} onValueChange={selectCaption} disabled={captionOptions.length === 0}>
                        <SelectTrigger className="h-8 w-28" aria-label="Captions">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="off">Off</SelectItem>
                          {captionOptions.map((caption) => (
                            <SelectItem key={`${caption.index}-${caption.label}`} value={String(caption.index)}>
                              {caption.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {captionOptions.length === 0 && (
                      <p className="-mt-2 text-right text-xs text-muted-foreground">No caption tracks in this stream.</p>
                    )}
                  </div>
                </PopoverContent>
              </Popover>

              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9"
                onClick={toggleLock}
                aria-label="Lock playback controls"
                title="Lock playback controls"
              >
                <LockKeyhole aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
                title={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              >
                {isFullscreen ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
              </Button>
            </div>
          </div>
          {qualityError && <p role="status" className="text-xs text-destructive">{qualityError}</p>}
        </div>
      )}
    </div>
  );
}