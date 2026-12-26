import { useId, type CSSProperties } from 'react';

/**
 * Official Google Gemini-style 4-point concave diamond star path on a 24x24 viewBox.
 * Shared across the dock trigger icons and the full-screen enter/exit morph overlay
 * so icon -> blue star bloom -> icon return is pixel-accurate.
 */
export const GEMINI_STAR_PATH =
  'M12 2 C12.58 7.52 16.48 11.42 22 12 C16.48 12.58 12.58 16.48 12 22 C11.42 16.48 7.52 12.58 2 12 C7.52 11.42 11.42 7.52 12 2 Z';

interface GeminiStarIconProps {
  size?: number;
  variant?: 'outline' | 'filled' | 'gemini';
  strokeWidth?: number;
  className?: string;
  style?: CSSProperties;
}

export function GeminiStarIcon({
  size = 20,
  variant = 'outline',
  strokeWidth = 1.9,
  className,
  style,
}: GeminiStarIconProps) {
  const reactId = useId();
  const gradId = `gts-gemini-grad-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const isOutline = variant === 'outline';
  const isGemini = variant === 'gemini';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      style={style}
    >
      {isGemini && (
        <defs>
          <linearGradient id={gradId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#6ba5ff" />
            <stop offset="52%" stopColor="#1a73e8" />
            <stop offset="100%" stopColor="#0b57d0" />
          </linearGradient>
        </defs>
      )}
      <path
        d={GEMINI_STAR_PATH}
        fill={isOutline ? 'none' : isGemini ? `url(#${gradId})` : 'currentColor'}
        stroke={isOutline ? 'currentColor' : 'none'}
        strokeWidth={isOutline ? strokeWidth : 0}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}
