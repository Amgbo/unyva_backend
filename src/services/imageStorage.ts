/**
 * Deleting stored images by their public URL.
 *
 * ImageKit deletes by file ID, which the app never stored; only the URL was
 * kept. The file ID is looked up from the URL's folder and file name.
 * Local uploads (development) are removed from uploads/<folder>/.
 */

import imagekit, { shouldUseImageKit } from '../config/imagekit.js';
import { deleteLocalFile } from '../config/multer.js';

/** "/unyva_idcards/123-idcard.jpg" from an ImageKit URL, or null if it is not one of ours. */
export function imageKitPathFromUrl(url: string): string | null {
  const endpoint = (process.env.IMAGEKIT_URL_ENDPOINT || '').replace(/\/+$/, '');
  if (!endpoint || !url.startsWith(endpoint)) return null;
  const rest = url.slice(endpoint.length).split('?')[0];
  // Drop an optional transformation segment such as /tr:w-300/.
  const path = rest.replace(/^\/tr:[^/]+/, '');
  try {
    return decodeURIComponent(path) || null;
  } catch {
    return path || null;
  }
}

/**
 * Deletes one stored image. Never throws: returns whether something was deleted.
 * @param localFolder uploads/ sub-folder used when ImageKit is not configured.
 */
export async function deleteStoredImage(url: string | null | undefined, localFolder: string): Promise<boolean> {
  if (!url) return false;
  try {
    if (shouldUseImageKit() && imagekit) {
      const filePath = imageKitPathFromUrl(url);
      if (!filePath) return false;
      const slash = filePath.lastIndexOf('/');
      const folder = slash > 0 ? filePath.slice(0, slash) : '/';
      const name = filePath.slice(slash + 1);
      if (!name) return false;

      const files = await imagekit.listFiles({ path: folder, searchQuery: `name = "${name.replace(/"/g, '')}"` });
      let deleted = false;
      for (const file of files as Array<{ fileId?: string; type?: string }>) {
        if (file.fileId && file.type !== 'folder') {
          await imagekit.deleteFile(file.fileId);
          deleted = true;
        }
      }
      return deleted;
    }

    const name = url.split('?')[0].split('/').pop();
    return name ? await deleteLocalFile(localFolder, name) : false;
  } catch (err) {
    console.warn('[images] Could not delete stored image:', (err as Error)?.message ?? err);
    return false;
  }
}
