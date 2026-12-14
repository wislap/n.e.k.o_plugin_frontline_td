// For buffers whose values can stay constant while their layer animates.
// One writer owns one non-interleaved attribute for its entire lifetime.
import type * as THREE from 'three';

export function commitAttribute(
  attribute: THREE.BufferAttribute,
  count: number,
  stride: number = attribute.itemSize,
): void {
  const n = Math.max(0, Math.min(count, attribute.count));
  if (n <= 0) return;
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, n * stride);
  attribute.needsUpdate = true;
}

export class AttributeWriter {
  private readonly attribute: THREE.BufferAttribute;
  private changed = false;
  private activeCount = 0;

  constructor(attribute: THREE.BufferAttribute) {
    this.attribute = attribute;
  }

  private write(offset: number, value: number): void {
    const data = this.attribute.array;
    const previous = data[offset];
    data[offset] = value;
    // Compare after conversion to the actual storage precision (Float32 or Uint32).
    if (previous !== data[offset]) this.changed = true;
  }

  setX(index: number, x: number): void {
    this.write(index * this.attribute.itemSize, x);
  }

  setXY(index: number, x: number, y: number): void {
    const offset = index * this.attribute.itemSize;
    this.write(offset, x);
    this.write(offset + 1, y);
  }

  setXYZ(index: number, x: number, y: number, z: number): void {
    const offset = index * this.attribute.itemSize;
    this.write(offset, x);
    this.write(offset + 1, y);
    this.write(offset + 2, z);
  }

  setMatrixAt(index: number, matrix: THREE.Matrix4): void {
    const offset = index * 16;
    const data = this.attribute.array;
    if (!this.changed) {
      const m = matrix.elements;
      let i = 0;
      while (i < 16 && data[offset + i] === Math.fround(m[i] ?? 0)) i++;
      if (i === 16) return;
      this.changed = true;
    }
    matrix.toArray(data, offset);
  }

  commit(count: number): void {
    // On growth the newly visible tail may never have reached the GPU.
    if (this.changed || count > this.activeCount) commitAttribute(this.attribute, count);
    this.activeCount = count;
    this.changed = false;
  }
}
