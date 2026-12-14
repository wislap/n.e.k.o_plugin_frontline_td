// Only layout changes require a new TSL graph. Lighting switches also drive
// uniforms, even when the same graph stays mounted.
import type { RenderCostToggles } from '../../client/ui-store';
import type { AovMode } from '../lookdev/aov-debug';

type PostOptions = Pick<RenderCostToggles, 'n8ao' | 'bloom' | 'smaa' | 'shadows'>;

export interface PostLayout {
  readonly gtao: boolean;
  readonly bloom: boolean;
  readonly output: 'inline' | 'cas' | 'smaa' | 'scene' | 'linear' | 'graded' | 'ao';
}

export interface PostLighting {
  readonly crease: boolean;
  readonly contactShadows: boolean;
}

export function resolvePostConfig(
  cost: PostOptions,
  mode: AovMode,
): { readonly layout: PostLayout; readonly lighting: PostLighting } {
  const beauty = mode === 'beauty';
  const gtao = cost.n8ao && (beauty || mode === 'indirect' || mode === 'ao');
  const bloom = beauty && cost.bloom;
  const contactShadows = beauty && cost.shadows;
  const crease = beauty && (gtao || bloom || contactShadows);

  let output: PostLayout['output'];
  switch (mode) {
    case 'beauty':
      // SMAA supplies the CAS input. Without SMAA, only the all-off layout
      // avoids the extra render target and dithers inline.
      output = cost.smaa ? 'smaa' : crease ? 'cas' : 'inline';
      break;
    case 'ao':
      output = gtao ? 'ao' : 'scene';
      break;
    case 'normal':
    case 'roughness':
      output = 'linear';
      break;
    case 'direct':
    case 'indirect':
      output = 'graded';
      break;
    case 'albedo':
    case 'shadow':
      output = 'scene';
      break;
  }

  return { layout: { gtao, bloom, output }, lighting: { crease, contactShadows } };
}
