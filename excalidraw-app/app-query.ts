import { QueryCache, QueryClient } from "@tanstack/react-query";

import { CloudApiError } from "./data/cloudStorage";
import { notifyAuthRequired } from "./data/cloud-auth-events";

const isAuthError = (error: unknown) =>
  error instanceof CloudApiError &&
  (error.status === 401 || error.code === "AUTH_REQUIRED");

export const appQueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => {
      if (isAuthError(error)) {
        notifyAuthRequired();
      }
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: false,
      refetchOnWindowFocus: true,
    },
    mutations: {
      retry: false,
    },
  },
});
