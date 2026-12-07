import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDevWebGpuPipelineWatch } from './webgpu-pipeline-watch';

describe('installDevWebGpuPipelineWatch', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns a no-op disposer when GPUDevice is unavailable', () => {
    const target = {};
    const uninstall = installDevWebGpuPipelineWatch({
      isSettled: () => true,
      target,
    });
    expect(() => {
      uninstall();
    }).not.toThrow();
  });

  it('ignores calls before boot settles and batches settled warnings with pre-reset labels', () => {
    vi.useFakeTimers();
    let settled = false;
    const warnings: string[] = [];

    class FakeGPUDevice {
      createRenderPipeline(desc: { label: string }): string {
        // Simulate Three.js synchronously resetting _renderPipelineDescriptor after dispatch.
        const captured = desc.label;
        desc.label = '';
        return captured;
      }
    }

    const fakeTarget = { GPUDevice: FakeGPUDevice };
    const origProtoMethod: unknown = Reflect.get(FakeGPUDevice.prototype, 'createRenderPipeline');
    const uninstall = installDevWebGpuPipelineWatch({
      isSettled: () => settled,
      onWarn: (msg) => {
        warnings.push(msg);
      },
      batchDelayMs: 100,
      target: fakeTarget,
    });

    const dev = new FakeGPUDevice();
    dev.createRenderPipeline({ label: 'renderPipeline_BootPass' });
    vi.advanceTimersByTime(150);
    expect(warnings).toEqual([]);

    settled = true;
    const res1 = dev.createRenderPipeline({ label: 'renderPipeline_WarTable_HeroPBR' });
    const res2 = dev.createRenderPipeline({ label: 'renderPipeline_WarTable_HeroPBR' });
    const res3 = dev.createRenderPipeline({ label: 'renderPipeline_GTAO' });
    expect(res1).toBe('renderPipeline_WarTable_HeroPBR');
    expect(res2).toBe('renderPipeline_WarTable_HeroPBR');
    expect(res3).toBe('renderPipeline_GTAO');
    expect(warnings).toEqual([]);

    vi.advanceTimersByTime(100);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('[dev:webgpu] 3 sync render pipeline(s)');
    expect(warnings[0]).toContain('renderPipeline_WarTable_HeroPBR(2)');
    expect(warnings[0]).toContain('renderPipeline_GTAO(1)');

    dev.createRenderPipeline({ label: 'renderPipeline_Late' });
    uninstall();
    expect(Reflect.get(FakeGPUDevice.prototype, 'createRenderPipeline')).toBe(origProtoMethod);
    vi.advanceTimersByTime(200);
    expect(warnings).toHaveLength(1);
  });
});
