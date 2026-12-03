import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { LocalCatalogImageStorage } from '../catalog/storage.js';
import { FormError } from '../catalog/validation.js';
import type { StorefrontEventImage } from '../../db/schema/index.js';

export const eventUploadLimit = 10 * 1024 * 1024;
const run = promisify(execFile);
export type EventAsset = { image: StorefrontEventImage } | { video: string };

export function createEventMedia(root: string, cleanupWarning: () => void) {
  const storage = new LocalCatalogImageStorage(root);
  let encoding = false;
  async function removeFile(path: string) {
    try {
      await unlink(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') cleanupWarning();
    }
  }
  return {
    root: storage.root,
    async saveImage(input: Buffer): Promise<EventAsset> {
      if (input.length > eventUploadLimit)
        throw new FormError('media', 'Use an image no larger than 10 MB.');
      const image = await storage.save(input);
      return {
        image: {
          storageKey: image.storageKey,
          sourceStorageKey: image.source.sourceStorageKey,
          sourceFormat: image.source.sourceFormat,
          width: image.width,
          height: image.height,
        },
      };
    },
    async saveVideo(input: Buffer): Promise<EventAsset> {
      if (
        input.length < 16 ||
        input.length > eventUploadLimit ||
        input.toString('ascii', 4, 8) !== 'ftyp'
      )
        throw new FormError(
          'media',
          'Choose an MP4 video no larger than 10 MB.',
        );
      if (encoding)
        throw new FormError(
          'media',
          'A video is being processed. Try again shortly.',
        );
      encoding = true;
      const key = randomUUID();
      const source = join(storage.root, key + '-input.mp4');
      const output = join(storage.root, key + '.mp4');
      const limits = {
        timeout: 35_000,
        maxBuffer: 256 * 1024,
        windowsHide: true,
      };
      try {
        await mkdir(storage.root, { recursive: true });
        await writeFile(source, input, { flag: 'wx' });
        const { stdout } = await run(
          'ffprobe',
          [
            '-v',
            'error',
            '-protocol_whitelist',
            'file',
            '-f',
            'mov',
            '-select_streams',
            'v:0',
            '-show_entries',
            'stream=width,height:format=duration',
            '-of',
            'json',
            source,
          ],
          limits,
        );
        const info = JSON.parse(stdout) as {
          streams?: { width: number; height: number }[];
          format?: { duration: string };
        };
        const frame = info.streams?.[0];
        const duration = Number(info.format?.duration);
        if (
          !frame ||
          frame.width < 2 ||
          frame.height < 2 ||
          frame.width > 3840 ||
          frame.height > 3840 ||
          !(duration > 0 && duration <= 20)
        )
          throw new Error('Unsupported video dimensions or duration.');
        await run(
          'ffmpeg',
          [
            '-nostdin',
            '-v',
            'error',
            '-xerror',
            '-protocol_whitelist',
            'file',
            '-threads',
            '2',
            '-f',
            'mov',
            '-i',
            source,
            '-t',
            '20',
            '-map',
            '0:v:0',
            '-an',
            '-sn',
            '-dn',
            '-map_metadata',
            '-1',
            '-map_chapters',
            '-1',
            '-vf',
            'scale=960:960:force_original_aspect_ratio=decrease:force_divisible_by=2,fps=24',
            '-filter_threads',
            '2',
            '-threads',
            '2',
            '-c:v',
            'libx264',
            '-preset',
            'fast',
            '-pix_fmt',
            'yuv420p',
            '-b:v',
            '1500k',
            '-maxrate',
            '1800k',
            '-bufsize',
            '3600k',
            '-movflags',
            '+faststart',
            output,
          ],
          limits,
        );
        if (!(await readFile(output)).length) throw new Error('Empty output.');
        return { video: key };
      } catch (error) {
        await removeFile(output);
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          throw new FormError(
            'media',
            'Video processing requires FFmpeg and FFprobe.',
          );
        throw new FormError(
          'media',
          'Choose a readable MP4 up to 20 seconds and 3840 pixels per side.',
        );
      } finally {
        await removeFile(source);
        encoding = false;
      }
    },
    async remove(asset: EventAsset) {
      if ('video' in asset)
        return removeFile(join(storage.root, asset.video + '.mp4'));
      try {
        const { storageKey, sourceStorageKey, sourceFormat } = asset.image;
        await storage.removeWithSource(
          storageKey,
          sourceStorageKey,
          sourceFormat,
        );
      } catch {
        cleanupWarning();
      }
    },
  };
}
