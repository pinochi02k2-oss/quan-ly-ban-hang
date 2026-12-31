import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { now, type Stage } from './stage';

/** For tests of components without a browser: what a page shows, and what its forms would do. */
export const ids = (html: string) => [...html.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1]!);
export const formOf = (html: string, id: string) => new RegExp(`<form[^>]*data-testid="${id}".*?</form>`).exec(html)?.[0] ?? '';

interface Handlers {
  children?: ReactNode;
  id?: string;
  type?: string;
  'aria-label'?: string;
  onSubmit?: (e: object) => void;
  onChange?: (e: { target: { value: string; checked: boolean } }) => void;
  onYes?: () => void;
  onClick?: () => void;
}
export type Made = ReactElement<Handlers>;
const within = (node: ReactNode): Made[] => Children.toArray(node).flatMap((n) => (isValidElement(n) ? [n as Made, ...within((n as Made).props.children)] : []));
/** The elements that a component makes of these properties. */
export function madeBy<P>(component: (props: P) => ReactNode, props: P): Made[] {
  let made: ReactNode;
  renderToStaticMarkup(createElement(() => (made = component(props))));
  return within(made);
}
/** Sends every form that a component makes of these properties, and says yes to every button that asks first. */
export function sendAll<P>(component: (props: P) => ReactNode, props: P): void {
  for (const { props: p } of madeBy(component, props)) {
    p.onSubmit?.({ preventDefault: () => undefined });
    p.onYes?.();
  }
}
const only = (found: Made[], what: string): Handlers => {
  if (found.length !== 1) throw new Error(`${found.length} of ${what}`);
  return found[0]!.props;
};
const button = (made: Made[], text: string) => only(made.filter((e) => e.type === 'button' && renderToStaticMarkup(e).includes(`>${text}<`)), `button "${text}"`);
/** Presses the button with this text. */
export const press = <P>(component: (props: P) => ReactNode, props: P, text: string): void => button(madeBy(component, props), text).onClick?.();

/**
 * One component that keeps what it keeps from one look at it to the next (see `stage.ts`). The components that it makes begin anew each
 * time. What somebody does ends when everything that follows from it has happened, and gives the new markup.
 */
export function onStage<P extends object>(component: (props: P) => ReactNode, first: P, around: (it: ReactNode) => ReactNode = (it) => it) {
  const stage: Stage = { kept: [], next: 0, changed: false, effects: [] };
  let props = first;
  let made: ReactNode;
  function make(): ReactNode {
    for (let turn = 0; turn < 25; turn += 1) {
      Object.assign(stage, { next: 0, changed: false, effects: [] });
      now.stage = stage;
      try {
        made = component(props);
      } finally {
        now.stage = null;
      }
      if (!stage.changed) return made;
    }
    throw new Error('It changes itself again and again');
  }
  let looks = 0;
  function look(): string {
    const turn = (looks += 1);
    const html = renderToStaticMarkup(around(createElement(make)));
    for (const effect of stage.effects) effect();
    // An effect has changed what the component keeps, or its caller has shown it something else.
    return stage.changed || looks > turn ? look() : html;
  }
  const after = async (_does: void): Promise<string> => (await new Promise((done) => setTimeout(done)), look());
  const parts = () => (look(), within(made));
  return {
    look,
    parts,
    /** The page has loaded anew, with other things in it. */
    show: (more: Partial<P>): string => ((props = { ...props, ...more }), look()),
    press: (text: string) => after(button(parts(), text).onClick?.()),
    type: (id: string, value: string) => after(only(parts().filter((e) => e.props.id === id && e.props.onChange), `field "${id}"`).onChange!({ target: { value, checked: false } })),
    tick: (checked: boolean, name?: string) =>
      after(only(parts().filter(({ props: p }) => p.type === 'checkbox' && p['aria-label'] === name), `box "${name}"`).onChange!({ target: { value: '', checked } })),
    submit: () => after(only(parts().filter((e) => e.props.onSubmit), 'form').onSubmit!({ preventDefault: () => undefined })),
  };
}
