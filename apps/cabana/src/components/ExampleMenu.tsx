import type { Component } from 'solid-js';
import { Menu } from '@calab/ui';
import { EXAMPLE_SCENARIOS } from '../lib/examples/scenarios.ts';
import { busy, openExample } from '../lib/project-store.ts';

/**
 * "Try example data": one entry per built-in example, with what is planted in it. Choosing one
 * generates it in the page and opens it in place of the open project.
 */
export const ExampleMenu: Component<{ alignEnd?: boolean }> = (props) => (
  <Menu
    label="Try example data"
    alignEnd={props.alignEnd}
    testid="example-menu"
    items={EXAMPLE_SCENARIOS.map((s) => ({
      label: s.title,
      description: s.planted,
      disabled: busy() ? 'Busy: wait for the current step to finish.' : null,
      testid: `example-${s.id}`,
      onSelect: () => void openExample(s.id),
    }))}
  />
);
