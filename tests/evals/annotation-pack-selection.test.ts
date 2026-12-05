import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, describe, expect, test } from 'vitest';
const home = await mkdtemp(join(tmpdir(), 'pack-selection-home-'));
process.env['DSH_HOME'] = home;
const { packSelection, selectedSources } =
  await import('../../evals/src/annotation/pack-selection.js');
const { readGroupedDataset } =
  await import('../../evals/src/data/group-read.js');
const { REPOSITORY_ROOT } = await import('./helpers/dataset.js');
const { buildAnnotationView } =
  await import('../../evals/src/annotation/workflow-view.js');
const { annotationContext } =
  await import('../../evals/src/annotation/workflow-view.js');
afterAll(async () => {
  await rm(home, { recursive: true, force: true });
});
async function config(name: string): Promise<unknown> {
  return JSON.parse(
    await readFile(join(REPOSITORY_ROOT, 'evals/plans', name), 'utf8'),
  ) as unknown;
}
describe('actual pilot/remainder selections', () => {
  test('pilot and remainder exactly partition the historical 24 roots and 117 production points', async () => {
    const pilot = packSelection(await config('cw-136-pilot-points.json'));
    const rest = packSelection(await config('cw-136-remainder-points.json'));
    const original: unknown = await config('cw-134-first-four.json');
    if (
      typeof original !== 'object' ||
      original === null ||
      !('workflow' in original) ||
      typeof original.workflow !== 'object' ||
      original.workflow === null ||
      !('points' in original.workflow)
    )
      throw new Error('plan fixture');
    expect(pilot).toEqual(original.workflow.points);
    expect(pilot).toHaveLength(20);
    expect(rest).toHaveLength(97);
    expect(new Set(pilot.map((p) => p.rootId)).size).toBe(4);
    const selection = [...pilot, ...rest];
    const historicalRoots = new Set(selection.map((p) => p.rootId));
    expect(historicalRoots.size).toBe(24);
    const key = (p: (typeof pilot)[number]) => JSON.stringify(p);
    const identities = selection.map(key).sort();
    expect(new Set(identities).size).toBe(117);
    const dataset = join(REPOSITORY_ROOT, 'evals/datasets/reviewer-v2');
    const dev = await readGroupedDataset(dataset, {
      split: 'dev',
      contentSet: 'workflows-v1',
      references: false,
    });
    expect(dev.problems).toEqual([]);
    const actual = dev.groups.flatMap(({ group, workflows }) =>
      workflows
        .filter(({ document }) => historicalRoots.has(document.rootId))
        .flatMap(({ document }) =>
          document.points.map((p) => ({
            group,
            rootId: document.rootId,
            pointId: p.pointId,
            viewId: p.primaryViewId,
          })),
        ),
    );
    expect(actual.map(key).sort()).toEqual(identities);
    const sources = await selectedSources(dataset, 'dev', selection);
    const context = annotationContext(
      await config('cw-136-annotation-context.json'),
    );
    for (const point of pilot) {
      const source = sources.get(point.group);
      if (source === undefined) throw new Error('source');
      const view = await buildAnnotationView(
        source,
        point.rootId,
        point.pointId,
        context,
      );
      expect(view.binding.promptFingerprint).not.toBe('');
      expect(view.request).not.toBeNull();
    }
    await expect(selectedSources(dataset, 'holdout', pilot)).rejects.toThrow();
    await expect(
      selectedSources(dataset, 'dev', [
        {
          ...pilot[0],
          group: 'f01-build-cleanup',
          rootId: 'missing',
          pointId: 'missing',
          viewId: 'missing',
        },
      ]),
    ).rejects.toThrow();
  }, 30000);
  test.each(
    [
      [],
      [{ group: 'f01', rootId: 'a', pointId: 'p', viewId: 'v', split: 'dev' }],
      [{ group: '../f01', rootId: 'a', pointId: 'p', viewId: 'v' }],
    ].map((value) => ({ value })),
  )('rejects invalid selector $value', ({ value }) => {
    expect(() => packSelection(value)).toThrow();
  });
  test('duplicate point cannot be smuggled in under another view', () => {
    const first = { group: 'f01', rootId: 'a', pointId: 'p', viewId: 'v' };
    expect(() => packSelection([first, { ...first, viewId: 'other' }])).toThrow(
      /duplicate/u,
    );
  });
});
