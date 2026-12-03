import {
  Activity,
  AlertTriangle,
  Armchair,
  BarChart3,
  Bell,
  Bug,
  Calendar,
  Camera,
  Car,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Compass,
  Cpu,
  Droplets,
  Eye,
  Flame,
  Globe,
  Image,
  Key,
  Laptop,
  LayoutGrid,
  Link2,
  List,
  MapPin,
  Menu,
  Moon,
  MoonStar,
  Navigation,
  Plane,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Star,
  Sun,
  Sunrise,
  Sunset,
  Ticket,
  TrainFront,
  User,
  Users,
  Wind,
  X,
  XCircle,
  type LucideIcon,
  type LucideProps,
} from 'lucide-react';

export type { LucideIcon, LucideProps };

export type UiIconSize = 14 | 16 | 18 | 20;

export const UI_ICONS = {
  Sun,
  Sunrise,
  Sunset,
  Moon,
  MoonStar,
  Cloud,
  CloudRain,
  CloudLightning,
  CloudSnow,
  CloudFog,
  CloudSun,
  Droplets,
  Wind,
  Camera,
  MapPin,
  Globe,
  Laptop,
  Car,
  Calendar,
  Sparkles,
  Star,
  Search,
  Settings,
  Cpu,
  Image,
  ClipboardList,
  Bell,
  Key,
  Users,
  User,
  TrainFront,
  Plane,
  Link2,
  Puzzle,
  Ticket,
  Armchair,
  Flame,
  BarChart3,
  Check,
  X,
  AlertTriangle,
  Plus,
  Menu,
  LayoutGrid,
  List,
  Compass,
  Clock,
  SlidersHorizontal,
  Activity,
  CheckCircle2,
  XCircle,
  RefreshCw,
  Bug,
  Eye,
  Navigation,
} as const satisfies Record<string, LucideIcon>;

export type UiIconName = keyof typeof UI_ICONS;

export {
  Activity,
  AlertTriangle,
  Armchair,
  BarChart3,
  Bell,
  Bug,
  Calendar,
  Camera,
  Car,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Compass,
  Cpu,
  Droplets,
  Eye,
  Flame,
  Globe,
  Image,
  Key,
  Laptop,
  LayoutGrid,
  Link2,
  List,
  MapPin,
  Menu,
  Moon,
  MoonStar,
  Navigation,
  Plane,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Star,
  Sun,
  Sunrise,
  Sunset,
  Ticket,
  TrainFront,
  User,
  Users,
  Wind,
  X,
  XCircle,
};

export interface UiIconProps extends Omit<LucideProps, 'size'> {
  icon: LucideIcon;
  size?: UiIconSize | (number & {});
  className?: string;
}

/** Crisp 1.5px-stroke Lucide icon wrapper with baseline alignment. */
export function UiIcon({
  icon: Icon,
  size = 16,
  strokeWidth = 1.5,
  className,
  ...rest
}: UiIconProps) {
  const classes = className ? `ui-icon ${className}` : 'ui-icon';
  const ariaHidden = rest['aria-hidden'] ?? (rest['aria-label'] ? undefined : true);
  return (
    <Icon
      size={size}
      strokeWidth={strokeWidth}
      className={classes}
      aria-hidden={ariaHidden}
      {...rest}
    />
  );
}

export interface WeatherGlyphProps {
  fogLikely?: boolean;
  cloudPct?: number | null;
  weatherCode?: number | null;
  night?: boolean;
  size?: UiIconSize | (number & {});
  className?: string;
}

function weatherGlyphIcon({
  fogLikely,
  cloudPct,
  weatherCode,
  night = false,
}: Pick<WeatherGlyphProps, 'fogLikely' | 'cloudPct' | 'weatherCode' | 'night'>): LucideIcon {
  if (fogLikely) return CloudFog;
  if (weatherCode == null) {
    return (cloudPct ?? 0) > 70 ? Cloud : night ? Moon : Sun;
  }
  if (weatherCode >= 95) return CloudLightning;
  if ((weatherCode >= 71 && weatherCode <= 77) || weatherCode === 85 || weatherCode === 86) {
    return CloudSnow;
  }
  if (weatherCode >= 51) return CloudRain;
  if (weatherCode === 3) return Cloud;
  if (weatherCode === 2) return night ? Cloud : CloudSun;
  if (weatherCode === 1) return night ? Moon : CloudSun;
  return night ? Moon : Sun;
}

/** Lucide weather glyph matching weatherIcon() tiers in map/weather.ts. */
export function WeatherGlyph({
  fogLikely,
  cloudPct,
  weatherCode,
  night = false,
  size = 16,
  className,
}: WeatherGlyphProps) {
  const Icon = weatherGlyphIcon({ fogLikely, cloudPct, weatherCode, night });
  return <UiIcon icon={Icon} size={size} className={className} />;
}

export type PopupSvgName = 'pin' | 'users' | 'plane' | 'close';

const POPUP_SVG_PATHS: Record<PopupSvgName, { cls: string; body: string }> = {
  pin: {
    cls: 'lucide-map-pin',
    body: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
  },
  users: {
    cls: 'lucide-users',
    body: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><path d="M16 3.128a4 4 0 0 1 0 7.744"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><circle cx="9" cy="7" r="4"/>',
  },
  plane: {
    cls: 'lucide-plane',
    body: '<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2"/>',
  },
  close: {
    cls: 'lucide-x',
    body: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  },
};

/** Inline 1.5px-stroke Lucide SVG markup for imperative MapLibre popups. */
export function popupSvg(name: PopupSvgName, size = 16): string {
  const s = Number.isFinite(size) && size > 0 ? size : 16;
  const spec = POPUP_SVG_PATHS[name];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="ui-icon lucide ${spec.cls}" aria-hidden="true">${spec.body}</svg>`;
}
