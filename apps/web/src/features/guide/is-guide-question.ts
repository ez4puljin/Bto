import { queryTerms } from '@tugeel/shared/text';

// Route a request to perform or learn a task, while leaving actual data questions in reports.
export function isGuideQuestion(text: string) {
  const keys = queryTerms(text).map((t) => t.phonetic);
  if (
    keys.some((k) =>
      /^(iaj|herhen|hanas?|zavar|tailbarla|zaga|zagad|zaj|zaavar|alham|ajilahgui|bolohgui|bolohgu|zagach|zach|zah)$/.test(
        k,
      ),
    )
  )
    return true;
  if (
    keys.some((k) =>
      /^(heden|hed|her|niit|nit|hedenii|onodor|ochigdor|hamgin|dun|hichnen|harul|gargaad|garga|jagsa)$/.test(
        k,
      ),
    )
  )
    return false;
  if (keys.length === 1 && /^(orlogo|butsalt|tologo)$/.test(keys[0] ?? '')) return true;
  if (keys.length <= 3 && keys.some((k) => /^(horogd|horgod|sain$|sainu$|hello$|hi$)/.test(k)))
    return true;
  if (keys.some((k) => /(mar|mer|mor)$/.test(k) && k.length >= 6)) return true;
  if (
    keys.some((k) =>
      /^(gesen|gsn|chadahgui|zaj|oldohgui|oldohgu|oilgohgui|oilgohgu|ajilahgui)$/.test(k),
    )
  )
    return true;
  return (
    keys.length <= 12 &&
    keys.some((k) =>
      /^(gargah|gargaj|avah|hih|hideg|burtgeh|nemeh|usgeh|orulah|batlah|hevleh|tsutslah|ustgah|zasah|tohirulah|butsah|solih|shiveh|toluleh|totsoh|bodoh|shalgah|toloh|hiamdrulah|ilgeh|harah|haah|hah|neeh|neh)$/.test(
        k,
      ),
    )
  );
}
