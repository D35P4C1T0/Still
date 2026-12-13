import { useEffect, type ReactNode } from "react";
import { terminalMouse } from "./mouse.js";
import {
  Box,
  Text,
  render as renderInk,
  useInput,
  useWindowSize,
  type Key,
  type Instance,
} from "ink";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_QUEUE, type Session } from "./session.js";
import type { Library } from "./library.js";
import { canPan, cameraLimits, framing, clock, phaseNames, type Provider, type Track } from "../shared.js";

export function queueSelection(list: Track[], cursor: number) {
  const offset = Math.max(0, Math.min(cursor, list.length - MAX_QUEUE));
  return {
    type: "select",
    ids: list.slice(offset, offset + MAX_QUEUE).map(track => track.id),
    index: cursor - offset,
  };
}

export function terminal(
  session: Session,
  library: Library,
  command: (data: Record<string, unknown>) => Promise<void>,
  quit: () => void,
  origin: string,
) {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    return { render() {}, close() {} };
  let provider: Provider = "local";
  let panel: "library" | "timer" | "webcam" = "library";
  let cameraMessage = "";
  let rows: Track[] = library.catalogs.get("local") || [];
  let cursor = 0,
    filter = "",
    searching = false,
    help = false;
  let message = "Enter plays the selected track. / searches.";
  let request = 0;
  let closed = false;
  let instance: Instance | null = null;
  let pending = Promise.resolve();
  const clean = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f]/g, "");
  let cachedRows: Track[] | undefined;
  let cachedFilter = "";
  let matches: Track[] = [];
  function filtered() {
    if (!filter) return rows;
    if (cachedRows !== rows || cachedFilter !== filter) {
      cachedRows = rows;
      cachedFilter = filter;
      const query = filter.toLowerCase();
      matches = rows.filter(t =>
        `${t.title} ${t.artist} ${t.category}`.toLowerCase().includes(query),
      );
    }
    return matches;
  }
  function render() {
    if (!closed) instance?.rerender(<View />);
  }
  const mouse = terminalMouse(delta => {
    if (panel === "library" && !help) click(delta < 0 ? "k" : "j", session.phaseRevision);
  });
  function click(text: string, revision: number, row?: Track) {
    pending = pending.then(async () => {
      if (closed) return;
      searching = false;
      if (row) {
        const index = filtered().findIndex(track => track.id === row.id);
        if (panel !== "library" || index < 0) return;
        cursor = index;
      }
      await keypress(text, { return: text === "Enter", escape: text === "Esc" }, revision);
    });
  }
  function Button({ action, children }: { action: string; children: ReactNode }) {
    const revision = session.phaseRevision;
    return <Box flexShrink={0} ref={mouse.target(button => {
      if (button === 0) click(action, revision);
    })}>{children}</Box>;
  }
  function sliderTarget(field: keyof typeof framing) {
    const [min, max] = cameraLimits[field];
    // Coalesce motion while a settings write is pending, including release.
    let queued: number | undefined;
    return mouse.target((button, offset, size) => {
      if (button !== 0 || size < 2) return;
      const waiting = queued !== undefined;
      queued = Math.round(min + offset / (size - 1) * (max - min));
      if (waiting) return;
      pending = pending.then(async () => {
        const next = queued;
        queued = undefined;
        if (closed || panel !== "webcam") return;
        stopMoving();
        if (session.settings[field] !== next)
          await command({ type: "settings", settings: { [field]: next } });
      }).catch((error: Error) => { cameraMessage = error.message; render(); });
    }, true);
  }
  function View() {
    const { columns, rows: height } = useWindowSize();
    const timerPanel = panel === "timer";
    const cameraPanel = panel === "webcam";
    const settings = session.settings;
    const phaseRevision = session.phaseRevision;
    useInput((input, key) => {
      const inputs =
        key.ctrl ||
        key.return ||
        key.escape ||
        key.leftArrow ||
        key.rightArrow ||
        key.upArrow ||
        key.downArrow ||
        key.backspace ||
        key.delete
          ? [input]
          : [...input];
      for (const text of inputs) {
        const pressed =
          text === "\r" || text === "\n" ? { ...key, return: true } : key;
        pending = pending.then(() => {
          if (!closed) return keypress(text, pressed, phaseRevision);
        });
      }
    });
    useEffect(mouse.enable, []);
    const list = filtered();
    cursor = Math.max(0, Math.min(cursor, list.length - 1));
    const music = session.queue[session.index];
    const visible = Math.max(1, height - (columns < 66 ? 19 : 16));
    const start = Math.max(
      0,
      Math.min(cursor - Math.floor(visible / 2), list.length - visible),
    );
    const track = list[cursor];
    const accent =
      session.phase === "short"
        ? "cyan"
        : session.phase === "long"
          ? "blue"
          : "green";
    const progress = Math.max(0, Math.min(1, 1 - session.remaining / session.phaseDuration));
    const sliderWidth = Math.max(6, Math.min(80, columns - 28));
    const tall = height >= 30 && columns >= 66 && !session.webcam?.error && !cameraMessage;
    function cameraSlider(field: keyof typeof framing, label: string, disabled = false) {
      const [min, max] = cameraLimits[field];
      const value = settings[field];
      const step = Math.round((value - min) / (max - min) * (sliderWidth - 1));
      return (
        <Box gap={1}>
          <Text dimColor={disabled}>{label.padEnd(16)}</Text>
          <Box flexDirection="column" ref={disabled ? undefined : sliderTarget(field)}>
            {(tall ? ["▄", "▀"] : ["█"]).map(block => (
              <Text key={block} wrap="truncate-end">
                <Text color={disabled ? "gray" : "cyan"}>{block.repeat(step)}</Text>
                <Text color={disabled ? "gray" : "white"} bold>█</Text>
                <Text color="gray" dimColor={disabled}>{(tall ? block : "░").repeat(sliderWidth - step - 1)}</Text>
              </Text>
            ))}
          </Box>
          <Text dimColor={disabled}>{value}%</Text>
        </Box>
      );
    }
    const barWidth = Math.max(12, Math.min(32, columns - 10));
    const filled = Math.round(progress * barWidth);
    const progressBar = "━".repeat(filled) + "░".repeat(barWidth - filled);
    const cycleDots = Array.from({ length: session.settings.interval }, (_, i) =>
      i < session.completed ? "●" : i === session.completed ? "◉" : "○",
    ).join(" ");
    return (
      <Box
        width={columns}
        height={height}
        flexDirection="column"
        overflow="hidden"
      >
        <Box justifyContent="space-between">
          <Text bold color={accent}>
            STILL
          </Text>
          <Text>
            <Text color={accent}>{phaseNames[session.phase]}</Text>{" "}
            <Text bold>{clock(session.remaining)}</Text>{" "}
            <Text dimColor>{session.deadline ? "running" : "paused"}</Text>{" "}
            <Text color={accent}>{cycleDots}</Text>
          </Text>
        </Box>
        <Text dimColor wrap="truncate-end">
          {origin} · OBS {origin}/overlay
        </Text>
        <Box
          borderStyle="round"
          borderColor={accent}
          paddingX={1}
          flexDirection="column"
        >
          <Text wrap="truncate-end">
            {session.playing ? "▶" : "Ⅱ"}{" "}
            {clean(music?.title || "No track selected")}
          </Text>
          <Box gap={2} flexWrap="wrap">
            <Button action="h"><Text dimColor={!music}>[h] Previous</Text></Button>
            <Button action=" "><Text bold color={accent}>{`[Space] ${session.playing ? "Pause" : "Play"}`}</Text></Button>
            <Button action="l"><Text dimColor={!music}>[l] Next</Text></Button>
            <Text dimColor>Queue {Math.max(0, session.index + 1)}/{session.queue.length}</Text>
          </Box>
          <Box gap={1} flexWrap="wrap">
            <Text>Volume</Text>
            <Button action="-"><Text color={accent}>[−]</Text></Button>
            <Text>{settings.volume}%</Text>
            <Button action="+"><Text color={accent}>[+]</Text></Button>
            <Text> · Fade</Text>
            <Button action="["><Text color={accent}>[−]</Text></Button>
            <Text>{settings.crossfade}s</Text>
            <Button action="]"><Text color={accent}>[+]</Text></Button>
            {session.webcam && <Button action="w"><Text>[w] Camera {session.webcam.state}</Text></Button>}
          </Box>
          <Text color={session.player ? accent : "yellow"} wrap="truncate-end">
            Audio: {session.player ? "connected" : "waiting for the OBS overlay"}
          </Text>
        </Box>
        <Box gap={1} flexWrap="wrap">
          {["Local", "Open Lo-Fi", "RoyaltyMusicFree", "Timer", "Webcam"].map((label, i) => {
            const active = panel === "library" ? ["local", "openlofi", "royalty"][i] === provider
              : i === (timerPanel ? 3 : 4);
            return (
              <Button key={label} action={String(i + 1)}>
                <Text bold={active} inverse={active} color={active ? accent : undefined}>
                  {` ${i + 1} ${label} `}
                </Text>
              </Button>
            );
          })}
        </Box>
        <Box
          borderStyle="round"
          borderColor={searching || panel !== "library" ? accent : "gray"}
          paddingX={1}
          flexDirection="column"
          flexGrow={1}
          overflow="hidden"
        >
          {cameraPanel ? (
            <Box flexDirection="column">
              <Text bold color={accent}>5 WEBCAM · {session.webcam?.state ?? "off"}</Text>
              {!session.webcam && <Text color="yellow">Launch with --webcam obs or --webcam dell for video.</Text>}
              {session.webcam?.error && <Text color="yellow">{session.webcam.error} Retrying…</Text>}
              {cameraSlider("camX", "← →  Move X")}
              {cameraSlider("camY", "↑ ↓  Move Y")}
              {cameraSlider("camPanX", "Shift+← → Pan X", !canPan(settings, "camPanX"))}
              {cameraSlider("camPanY", "Shift+↑ ↓ Pan Y", !canPan(settings, "camPanY"))}
              {cameraSlider("camWidth", "[a/d] Width")}
              {cameraSlider("camHeight", "[s/f] Height", settings.camLock)}
              {cameraSlider("camZoom", "[z/x] Zoom")}
              <Box gap={2} flexWrap="wrap">
                <Button action="v"><Text color={accent}>[v] Lock 16:9 {settings.camLock ? "On" : "Off"}</Text></Button>
                <Button action="0"><Text>[0] Reset framing</Text></Button>
                {session.webcam && <Button action="w"><Text>[w] {session.webcam.state === "hidden" ? "Show" : "Hide"} camera</Text></Button>}
              </Box>
              {cameraMessage && <Text color="yellow">{clean(cameraMessage)}</Text>}
            </Box>
          ) : timerPanel ? (
            <Box flexDirection="column" gap={1}>
              <Text bold color={accent}>
                4 TIMER
              </Text>
              <Box flexDirection="column">
                <Text>
                  <Text color={accent}>{phaseNames[session.phase]}</Text> ·{" "}
                  <Text bold>{clock(session.remaining)}</Text> ·{" "}
                  <Text dimColor>
                    {session.deadline === null ? "paused" : "running"}
                  </Text>
                </Text>
                <Text color={accent}>{progressBar}</Text>
                <Text dimColor>
                  {cycleDots} · {session.completed}/{session.settings.interval}{" "}
                  focus sessions complete
                </Text>
              </Box>
              <Box gap={2} flexWrap="wrap">
                <Button action="s"><Text color={accent}>[s] Start</Text></Button>
                <Button action="p"><Text>[p] Pause</Text></Button>
                <Button action="n"><Text>[n] Skip</Text></Button>
                <Button action="r"><Text>[r] Reset</Text></Button>
                <Button action="t"><Text>[Enter/t] Toggle</Text></Button>
              </Box>
            </Box>
          ) : (
            <>
              <Box gap={1} flexWrap="wrap">
                <Button action="/"><Text color={accent}>[/] Search</Text></Button>
                <Button action="Esc"><Text>[Esc] Clear</Text></Button>
                <Button action="g"><Text>[g] Refresh</Text></Button>
                <Button action="a"><Text>[a] Append</Text></Button>
                <Button action="c"><Text>[c] Credits</Text></Button>
              </Box>
              <Box ref={mouse.target(button => { if (!button) click("/", phaseRevision); })}>
                <Text wrap="truncate-end">
                  {searching ? "SEARCH: " : "Filter: "}
                  {clean(filter)}
                  {searching ? "▏" : ""}{" "}
                  <Text dimColor>({list.length} tracks)</Text>
                </Text>
              </Box>
              <Text dimColor wrap="truncate-end">
                {clean(message)}
              </Text>
              {help ? (
                <Box flexDirection="column">
                  <Text>t timer · r reset · n skip · Space music</Text>
                  <Text>h/l previous/next · j/k or arrows browse</Text>
                  <Text>Enter play · a append · / search · g refresh</Text>
                  <Text>
                    1/2/3 source · 4 timer · 5 webcam · -/+ volume · [/] crossfade
                  </Text>
                  <Text>c export credits · Esc back · ? help · q quit</Text>
                </Box>
              ) : (
                <Box flexDirection="column">
                  {!list.length && !message.startsWith("Loading") && (
                    <Text dimColor>
                      {filter
                        ? "No matching tracks."
                        : "No tracks here. Choose 2 or 3 for online music."}
                    </Text>
                  )}
                  {list.slice(start, start + visible).map((item, i) => (
                    <Box key={item.id} height={1} flexShrink={0} ref={mouse.target(button =>
                      click(button === 2 ? "a" : "Enter", phaseRevision, item)
                    )}>
                      <Text inverse={start + i === cursor} color={start + i === cursor ? accent : undefined} wrap="truncate-end">
                        {start + i === cursor ? "›" : " "} {clean(item.title)}{" "}
                        <Text dimColor> / {clean(item.category)}</Text>
                      </Text>
                    </Box>
                  ))}
                </Box>
              )}
            </>
          )}
        </Box>
        {panel === "library" && track && height >= 20 && (
          <Text dimColor wrap="truncate-end">
            {clean(track.artist)} · {clean(track.source || "Local file")}
          </Text>
        )}
        <Box gap={2} justifyContent="space-between">
          {panel === "library" ? (
            <Box gap={1}>
              <Button action="?"><Text color={accent}>? help</Text></Button>
              <Button action="Enter"><Text>· Enter play</Text></Button>
              {columns >= 76 && <Text dimColor>· Click play · Right-click append · Wheel browse</Text>}
            </Box>
          ) : <Text dimColor>{cameraPanel ? "Click or drag bars · Auto-save" : "Click a timer control"}</Text>}
          <Button action="q"><Text>q quit</Text></Button>
        </Box>
      </Box>
    );
  }
  async function load(next: Provider, refresh = false) {
    const current = ++request;
    provider = next;
    help = false;
    stopMoving();
    panel = "library";
    filter = "";
    cursor = 0;
    rows = [];
    message = `Loading ${next}…`;
    render();
    try {
      const result = await library.load(next, refresh);
      if (current !== request) return;
      rows = result.tracks;
      message = result.warning || `${rows.length} tracks ready.`;
    } catch (e) {
      if (current === request) message = (e as Error).message;
    }
    render();
  }
  // Ordinary terminals send only repeated presses. Start our own repeat
  // clock only once we have evidence that the terminal reports releases.
  const arrows = ["leftArrow", "rightArrow", "upArrow", "downArrow"] as const;
  type Arrow = typeof arrows[number];
  const held = new Map<Arrow, { after: number; pan: boolean }>();
  let repeat: ReturnType<typeof setInterval> | undefined;
  let reportsEvents = false;
  function stopMoving() {
    held.clear();
    clearInterval(repeat);
    repeat = undefined;
  }
  function move(single?: Arrow) {
    const now = performance.now();
    const settings = session.settings;
    const changes: Partial<typeof framing> = {};
    for (const [arrow, { after, pan }] of held) {
      if (single ? single !== arrow : now < after) continue;
      const horizontal = arrow === "leftArrow" || arrow === "rightArrow";
      const field = pan ? (horizontal ? "camPanX" : "camPanY") : (horizontal ? "camX" : "camY");
      if ((field === "camPanX" || field === "camPanY") && !canPan(settings, field)) continue;
      const sign = arrow === "leftArrow" || arrow === "upArrow" ? -1 : 1;
      changes[field] = (changes[field] ?? settings[field]) + sign * (pan ? 2 : 1);
    }
    for (const field of Object.keys(changes) as (keyof typeof framing)[]) {
      const [min, max] = cameraLimits[field];
      changes[field] = Math.max(min, Math.min(max, changes[field]!));
      if (changes[field] === settings[field]) delete changes[field];
    }
    if (Object.keys(changes).length) return command({ type: "settings", settings: changes });
  }
  function cameraArrow(arrow: Arrow, { eventType: event, shift: pan = false }: Partial<Key>) {
    if (event === "repeat" || event === "release") reportsEvents = true;
    if (event === "release") held.delete(arrow);
    else if (event === "repeat") {
      if (!held.has(arrow)) return;
      held.set(arrow, { after: 0, pan });
    } else {
      held.set(arrow, { after: performance.now() + 300, pan });
    }
    if (!held.size) stopMoving();
    else if (reportsEvents && !repeat) {
      repeat = setInterval(() => {
        pending = pending.then(() => move()).catch((error: Error) => {
          stopMoving();
          cameraMessage = error.message;
          render();
        });
      }, 50);
    }
    if (event !== "release" && event !== "repeat")
      return move(arrow);
  }
  function adjustCamera(text: string) {
    const settings = session.settings;
    const change = (field: keyof typeof framing, delta: number) => {
      const [min, max] = cameraLimits[field];
      return { [field]: Math.max(min, Math.min(max, settings[field] + delta)) };
    };
    if (text === "v") return { camLock: !settings.camLock };
    if (text === "0") return { ...framing, camLock: true };
    if (text === "a" || text === "d") return change("camWidth", text === "a" ? -1 : 1);
    if (text === "s" || text === "f") {
      if (settings.camLock) throw Error("Press v to unlock height.");
      return change("camHeight", text === "s" ? -1 : 1);
    }
    if (text === "z" || text === "x") return change("camZoom", text === "z" ? -5 : 5);
  }
  async function keypress(text: string, key: Partial<Key>, phaseRevision: number) {
    try {
      const arrow = arrows.find(name => key[name]);
      if (panel === "webcam" && arrow) {
        await cameraArrow(arrow, key);
        return;
      }
      if (key.eventType === "release") return;
      mouse.cancelDrag();
      if (key.escape || text === "0") stopMoving();
      if (key.ctrl && text === "c") {
        quit();
        return;
      }
      if (searching) {
        if (key.escape || key.return) searching = false;
        else if (key.backspace || key.delete) filter = filter.slice(0, -1);
        else if (
          text &&
          !key.ctrl &&
          !key.meta &&
          !/[\x00-\x1f\x7f]/.test(text)
        )
          filter += text;
        cursor = 0;
        render();
        return;
      }
      const list = filtered();
      cursor = Math.max(0, Math.min(cursor, list.length - 1));
      cameraMessage = "";
      const adjustment = panel === "webcam" && adjustCamera(text);
      if (adjustment) {
        await command({ type: "settings", settings: adjustment });
      } else if (text === "q") {
        quit();
        return;
      } else if (text === "w" && session.webcam) {
        await command({ type: "webcam", visible: session.webcam.state === "hidden" });
      } else if (text === "?") help = !help;
      else if (key.escape) {
        filter = "";
        help = false;
      } else if (text === "4" || text === "5") {
        stopMoving();
        panel = text === "4" ? "timer" : "webcam";
        help = false;
      } else if (panel === "timer" && (text === "s" || text === "p")) {
        await command({
          type: "timer",
          phaseRevision,
          action: text === "s" ? "start" : "pause",
        });
      } else if (panel === "timer" && key.return) {
        await command({ type: "timer", action: "toggle", phaseRevision });
      } else if (text === "/" && panel === "library") searching = true;
      else if (text === "j" || key.downArrow) cursor++;
      else if (text === "k" || key.upArrow) cursor--;
      else if (text === "1") {
        void load("local");
        return;
      } else if (text === "2") {
        void load("openlofi");
        return;
      } else if (text === "3") {
        void load("royalty");
        return;
      } else if (text === "g") {
        void load(provider, true);
        return;
      } else if (key.return && panel === "library" && list[cursor]) {
        await command(queueSelection(list, cursor));
        if (list.length > MAX_QUEUE)
          message = `Queue limited to ${MAX_QUEUE} tracks. Search to narrow the list.`;
      } else if (text === "a" && panel === "library" && list[cursor])
        await command({ type: "append", id: list[cursor].id });
      else if (text === "t" || text === "r" || text === "n")
        await command({
          type: "timer",
          action: { t: "toggle", r: "reset", n: "skip" }[text],
          phaseRevision,
        });
      else if (text === " " || text === "h" || text === "l")
        await command({
          type: "music",
          action: { " ": "toggle", h: "previous", l: "next" }[text],
        });
      else if (["-", "+", "="].includes(text))
        await command({
          type: "settings",
          settings: {
            volume: Math.max(
              0,
              Math.min(100, session.settings.volume + (text === "-" ? -1 : 1)),
            ),
          },
        });
      else if (text === "[" || text === "]")
        await command({
          type: "settings",
          settings: {
            crossfade: Math.max(
              0,
              Math.min(
                30,
                session.settings.crossfade + (text === "[" ? -1 : 1),
              ),
            ),
          },
        });
      else if (text === "c") {
        await writeFile(join(library.directory, "credits.txt"), session.credits(), {
          mode: 0o600,
        });
        message = "Queue credits saved to credits.txt in the data directory.";
      }
    } catch (e) {
      if (panel === "webcam") cameraMessage = (e as Error).message;
      else message = (e as Error).message;
    }
    render();
  }
  instance = renderInk(<View />, {
    kittyKeyboard: { mode: "auto", flags: ["disambiguateEscapeCodes", "reportEventTypes"] },
    alternateScreen: true,
    exitOnCtrlC: false,
    interactive: true,
  });
  return {
    render,
    close() {
      if (closed) return;
      stopMoving();
      closed = true;
      instance?.unmount();
    },
  };
}
