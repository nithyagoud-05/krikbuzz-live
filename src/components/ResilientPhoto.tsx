import { useState } from 'react';
import fallbackStadium from '../assets/images/stadium_night_backdrop_1798266720544.jpg';

interface ResilientPhotoProps {
  src: string;
  alt: string;
  className?: string;
  fallbackSrc?: string;
  loading?: 'eager' | 'lazy';
  ariaHidden?: boolean;
}

/**
 * Renders an optimized, responsive photograph with automatic fallback to a
 * bundled local stadium backdrop and finally a midnight-navy gradient surface
 * so broken image frames can never appear.
 */
export function ResilientPhoto({
  src,
  alt,
  className = '',
  fallbackSrc = fallbackStadium,
  loading = 'lazy',
  ariaHidden = false,
}: ResilientPhotoProps) {
  const [stage, setStage] = useState<'primary' | 'fallback' | 'none'>('primary');

  if (stage === 'none') {
    return (
      <div
        aria-hidden={ariaHidden || undefined}
        className={`bg-gradient-to-br from-[#0e1624] via-[#090d14] to-[#0d1820] ${className}`}
      />
    );
  }

  const activeSrc = stage === 'primary' ? src : fallbackSrc;

  return (
    <img
      src={activeSrc}
      alt={ariaHidden ? '' : alt}
      aria-hidden={ariaHidden || undefined}
      loading={loading}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => {
        setStage((prev) => {
          if (prev === 'primary' && fallbackSrc && fallbackSrc !== src) {
            return 'fallback';
          }
          return 'none';
        });
      }}
      className={className}
    />
  );
}

/**
 * Strictly verified, licensed portrait URL mapping keyed by exact player name.
 * Intentionally empty for simulated/exhibition lineups so no unverified or
 * mismatched face is ever displayed.
 */
const VERIFIED_PLAYER_PORTRAITS: Readonly<Record<string, string>> = {};

function getPlayerInitials(name: string): string {
  const tokens = name
    .replace(/\./g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return 'P';
  if (tokens.length === 1) return tokens[0].slice(0, 2).toUpperCase();
  return `${tokens[0][0]}${tokens[tokens.length - 1][0]}`.toUpperCase();
}

interface PlayerAvatarProps {
  name: string;
  accent?: 'lime' | 'neutral' | 'amber';
  size?: 'sm' | 'md';
}

/**
 * Renders a licensed, verified player portrait only when explicitly mapped.
 * Otherwise displays a clean broadcast monogram badge matching the dark sports
 * palette—never decorative or AI-generated faces.
 */
export function PlayerAvatar({ name, accent = 'neutral', size = 'sm' }: PlayerAvatarProps) {
  const [failed, setFailed] = useState(false);
  const portraitUrl = VERIFIED_PLAYER_PORTRAITS[name];

  const dims = size === 'md' ? 'h-9 w-9 text-xs' : 'h-7 w-7 text-xs';
  const tone =
    accent === 'lime'
      ? 'border-[#3f6212]/35 bg-[#c6f135]/28 text-[#2f4b0c]'
      : accent === 'amber'
        ? 'border-[#b45309]/30 bg-amber-50 text-[#92400e]'
        : 'border-[#e3e6e0] bg-[#ecefe8] text-[#0e1520]';

  if (portraitUrl && !failed) {
    return (
      <img
        src={portraitUrl}
        alt={`${name} portrait`}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${dims} shrink-0 rounded-full border border-[#e3e6e0] object-cover object-top`}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className={`inline-flex ${dims} shrink-0 items-center justify-center rounded-full border font-display font-bold tracking-wide select-none ${tone}`}
    >
      {getPlayerInitials(name)}
    </span>
  );
}
