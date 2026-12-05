import { ExtensionContext } from 'asyar-sdk/worker';
import { CommandArgs, execSh, firstLine, serveCommands, str } from './kit';
import manifest from '../manifest.json';

/**
 * Sound-design prep for the launcher: QLab-style tooling, not a converter UI.
 *
 * Every command takes one absolute audio path. `guard()` is the single place a
 * path is trusted: it requires a leading `/`, refuses `..`, and requires a known
 * audio extension so a typo cannot hand an arbitrary file to ffmpeg.
 *
 * Output never overwrites its input. The derived name carries a suffix, and an
 * existing target is rejected before ffmpeg starts.
 *
 * The binaries live under /opt/homebrew, which the host does not trust for
 * `shell:spawn`, so every call goes through `execSh()`.
 */

const EXT_ID = 'com.prismatic7.audio';
const FFMPEG = '/opt/homebrew/bin/ffmpeg';
const FFPROBE = '/opt/homebrew/bin/ffprobe';

const AUDIO = /\.(wav|aif|aiff|flac|mp3|m4a|ogg|opus)$/i;
const INSPECT_MS = 20_000;
const TRANSCODE_MS = 120_000;

interface Media {
  /** Absolute input path, unchanged. */
  input: string;
  dir: string;
  base: string;
  ext: string;
}

const context = new ExtensionContext();

function guard(args: CommandArgs): Media {
  const file = str(args, 'file');
  if (!file) throw new Error('no file given — expected an absolute path to an audio file');
  if (!file.startsWith('/')) throw new Error(`bad path "${file}" — expected an absolute path`);
  if (file.split('/').includes('..')) throw new Error(`bad path "${file}" — ".." is not allowed`);
  if (!AUDIO.test(file)) {
    throw new Error(`bad file "${file}" — expected one of wav aif aiff flac mp3 m4a ogg opus`);
  }
  const slash = file.lastIndexOf('/');
  const name = file.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  return {
    input: file,
    dir: slash === 0 ? '/' : file.slice(0, slash),
    base: name.slice(0, dot),
    ext: name.slice(dot).toLowerCase(),
  };
}

/**
 * Refuse an occupied target, then run ffmpeg. `test -e` is a second round trip
 * rather than a shell pipeline: nested quoting is where a path would get lost.
 */
async function transcode(media: Media, suffix: string, outExt: string, args: string[]) {
  const out = `${media.dir}/${media.base}${suffix}${outExt}`;

  const check = await execSh(context, '/bin/test', ['-e', out], { timeoutMs: 5_000 });
  if (check.code === 0) throw new Error(`${out} exists — refusing to overwrite`);

  const result = await execSh(context, FFMPEG, ['-y', '-i', media.input, ...args, out], {
    timeoutMs: TRANSCODE_MS,
  });
  if (result.code !== 0) throw new Error(firstLine(result.stderr, `ffmpeg exited ${result.code}`));
  return out;
}

serveCommands(context, EXT_ID, manifest, {
  'inspect': async (args: CommandArgs) => {
    const media = guard(args);
    const result = await execSh(
      context,
      FFPROBE,
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration,bit_rate:stream=codec_name,sample_rate,channels',
        '-of',
        'default=nw=1',
        media.input,
      ],
      { timeoutMs: INSPECT_MS },
    );
    if (result.code !== 0) {
      // The path is user-supplied and ffprobe's own message names the problem
      // (missing file, not audio) better than anything invented here.
      throw new Error(firstLine(result.stderr, `ffprobe exited ${result.code}`));
    }

    const field = (key: string): string => {
      const line = result.stdout.split('\n').find((l) => l.startsWith(`${key}=`));
      return line ? line.slice(key.length + 1).trim() : '';
    };

    const duration = Number(field('duration'));
    if (!Number.isFinite(duration)) {
      throw new Error(firstLine(result.stderr, 'ffprobe returned no duration'));
    }
    const bitrate = Number(field('bit_rate'));
    const kbps = Number.isFinite(bitrate) ? Math.round(bitrate / 1000) : 0;

    const first = `${field('codec_name') || 'unknown'} ${field('sample_rate') || '?'} Hz ${
      field('channels') || '?'
    } ch`;
    return kbps > 0
      ? `${first} · ${duration.toFixed(1)}s · ${kbps} kbps`
      : `${first} · ${duration.toFixed(1)}s`;
  },

  'wav48': async (args: CommandArgs) => {
    const media = guard(args);
    const out = await transcode(media, '_48k', '.wav', ['-ar', '48000', '-c:a', 'pcm_s24le']);
    return `${out} · 48 kHz 24-bit`;
  },

  'mp3': async (args: CommandArgs) => {
    const media = guard(args);
    const out = await transcode(media, '_mp3', '.mp3', ['-c:a', 'libmp3lame', '-q:a', '2']);
    return `${out} · VBR q2`;
  },

  'loudness': async (args: CommandArgs) => {
    const media = guard(args);
    const result = await execSh(
      context,
      FFMPEG,
      [
        '-hide_banner',
        '-nostats',
        '-i',
        media.input,
        // `peak=true` adds the True peak block; without it there is no dBFS figure.
        '-filter_complex',
        'ebur128=peak=true',
        '-f',
        'null',
        '-',
      ],
      { timeoutMs: TRANSCODE_MS },
    );
    if (result.code !== 0) {
      throw new Error(firstLine(result.stderr, `ffmpeg exited ${result.code}`));
    }

    // The summary block holds I: under "Integrated loudness", LRA: under
    // "Loudness range" and Peak: under "True peak" — three separate lines.
    // Only the tail after "Summary:" is read, so per-frame lines cannot match.
    const summaryAt = result.stderr.lastIndexOf('Summary:');
    const summary = summaryAt === -1 ? result.stderr : result.stderr.slice(summaryAt);
    const value = (label: string): string => {
      const match = new RegExp(`^\\s*${label}:\\s*(-?[\\d.]+)`, 'm').exec(summary);
      return match ? match[1] : '';
    };

    const integrated = value('I');
    if (!integrated) {
      throw new Error(firstLine(result.stderr, 'no integrated loudness reported'));
    }

    const parts = [`integrated ${integrated} LUFS`];
    const lra = value('LRA');
    const peak = value('Peak');
    if (lra) parts.push(`LRA ${lra} LU`);
    if (peak) parts.push(`peak ${peak} dBFS`);
    return parts.join(' · ');
  },

  'mono': async (args: CommandArgs) => {
    const media = guard(args);
    const out = await transcode(media, '_mono', '.wav', [
      '-ac',
      '1',
      '-ar',
      '48000',
      '-c:a',
      'pcm_s24le',
    ]);
    return `${out} · mono 48 kHz`;
  },
});
