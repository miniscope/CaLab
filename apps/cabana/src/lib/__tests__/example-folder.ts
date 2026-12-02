/** The example animal as an opened folder (a file-input pick, or in memory), for tests that read it. */
import { MemoryDir, openProject, type OpenedProject, type ProjectFolder } from '@calab/project';
import { exampleAnimalFiles, type ExampleOptions } from '../examples/example-project.ts';

/** The example animal's files as the entries of a picked folder named `mouse1`. */
export async function exampleFolder(): Promise<ProjectFolder> {
  const files = await exampleAnimalFiles();
  return {
    rootName: 'mouse1',
    handle: null,
    entries: [...files].map(([path, bytes]) => ({
      file: new File([bytes], path.split('/').pop() ?? path),
      relPath: `mouse1/${path}`,
    })),
  };
}

/** The example animal, opened. */
export async function exampleOpened(): Promise<OpenedProject> {
  return openProject(await exampleFolder(), new Date('2026-12-03T00:00:00.000Z'));
}

/** The example made with `options`, opened from a folder in memory as the app opens it. */
export async function exampleInMemory(
  options: ExampleOptions,
  name = 'mouse1',
): Promise<OpenedProject> {
  const handle = MemoryDir.fromFiles(name, await exampleAnimalFiles(options));
  return openProject({ rootName: name, handle, entries: [] }, new Date('2026-12-03T00:00:00.000Z'));
}
