import {
  atom,
  Provider,
  useAtom,
  useAtomValue,
  useSetAtom,
  createStore,
  type PrimitiveAtom,
} from "jotai";
import { useLayoutEffect } from "react";

export const appJotaiStore = createStore();

export { atom, Provider, useAtom, useAtomValue, useSetAtom };

export const useAtomWithInitialValue = <T, A extends PrimitiveAtom<T>>(
  atom: A,
  initialValue: T | (() => T),
) => {
  const [value, setValue] = useAtom(atom);

  /* eslint-disable react-hooks/exhaustive-deps -- initialValue 只在挂载时种入一次 */
  useLayoutEffect(() => {
    if (typeof initialValue === "function") {
      // @ts-ignore setValue accepts lazy updater overloads
      setValue(initialValue());
    } else {
      setValue(initialValue);
    }
  }, []);
  /* eslint-enable react-hooks/exhaustive-deps */

  return [value, setValue] as const;
};
