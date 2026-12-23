import { useState } from 'react';
import { UserRound } from 'lucide-react';

export function AccountAvatar({
  src,
  name,
  alt,
  className,
}: {
  src?: string | null;
  name?: string | null;
  alt: string;
  className: string;
}) {
  const [broken, setBroken] = useState<string>();
  const words = name?.trim().split(/\s+/u).filter(Boolean) ?? [];
  const first = Array.from(words[0] ?? '');
  const initials = words.length > 1 ? first[0] + Array.from(words[words.length - 1])[0] : first[0];
  if (src && src !== broken && src !== '/avatar.jpeg')
    return <img className={className} alt={alt} src={src} onError={() => setBroken(src)} />;
  return (
    <span
      role="img"
      aria-label={alt}
      className={
        className +
        ' bg-accent-weak text-accent inline-flex items-center justify-center font-semibold'
      }
    >
      {initials?.toUpperCase() || <UserRound className="size-1/2" />}
    </span>
  );
}
