import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach } from "bun:test";

afterEach(cleanup);

export const createTestQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: Infinity,
      },
      mutations: {
        retry: false,
      },
    },
  });

export const createQueryWrapper = (queryClient = createTestQueryClient()) => {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, Wrapper };
};

export const renderWithQueryClient = (
  ui: ReactElement,
  queryClient = createTestQueryClient(),
) => {
  const { Wrapper } = createQueryWrapper(queryClient);
  return {
    queryClient,
    ...render(ui, { wrapper: Wrapper }),
  };
};
