// Pure canvas thumbnail renderer for tactical sector previews (Contract B/C):
// paints MapPreviewData RGBA pixels via ImageData and overlays crisp CSS
// start/enemy/outpost/anchor markers without touching Three.js or render/.
import { useEffect, useRef } from 'react';
import type { MapPreviewData, MapPreviewPointRole } from '../../client/map-preview';
import { cx } from '../kit/index';
import styles from './MapThumbnail.module.css';

const ROLE_CLASS: Record<MapPreviewPointRole, string> = {
  player: styles['markerPlayer'] ?? '',
  enemy: styles['markerEnemy'] ?? '',
  outpost: styles['markerOutpost'] ?? '',
  anchor: styles['markerAnchor'] ?? '',
};

export interface MapThumbnailProps {
  readonly preview: MapPreviewData;
  readonly label: string;
  readonly className?: string | undefined;
}

export function MapThumbnail({ preview, label, className }: MapThumbnailProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hasDimensions = preview.width > 0 && preview.height > 0;
  const aspectRatio = hasDimensions ? `${preview.width} / ${preview.height}` : '3 / 2';

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (ctx === null) {
      return;
    }
    const { width, height, pixels } = preview;
    if (width <= 0 || height <= 0) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    const imageData = ctx.createImageData(width, height);
    if (pixels.length === imageData.data.length) {
      imageData.data.set(pixels);
    }
    ctx.putImageData(imageData, 0, 0);
  }, [preview]);

  return (
    <div className={cx(styles['frame'], className)} style={{ aspectRatio }}>
      <canvas
        ref={canvasRef}
        width={Math.max(1, preview.width)}
        height={Math.max(1, preview.height)}
        className={styles['canvas']}
        role="img"
        aria-label={label}
      />
      {hasDimensions &&
        preview.points.map((pt) => (
          <span
            key={pt.name}
            aria-hidden="true"
            className={cx(styles['marker'], ROLE_CLASS[pt.role])}
            style={{
              left: `${((pt.x + 0.5) / preview.width) * 100}%`,
              top: `${((pt.y + 0.5) / preview.height) * 100}%`,
            }}
          />
        ))}
    </div>
  );
}
