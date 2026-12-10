import { NextResponse, type NextRequest } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";

const AUTH_TIMEOUT_MS = 3500;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    promise,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const pathname = request.nextUrl.pathname;

  const isAuthPage = pathname === "/connexion" || pathname === "/inscription";
  const isStudentRoute =
    pathname.startsWith("/compte") ||
    pathname.startsWith("/dashboard") ||
    pathname.startsWith("/abonnement") ||
    pathname.startsWith("/cours") ||
    pathname.startsWith("/notifications");
  const isAdminRoute = pathname.startsWith("/admin");

  // 0. Sur les pages publiques ou API, ne pas bloquer l'Edge Middleware avec un appel Supabase
  if (!isAuthPage && !isStudentRoute && !isAdminRoute) {
    return response;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Si Supabase n'est pas encore configuré en local, autoriser la navigation
  if (!supabaseUrl || !supabaseAnonKey || supabaseUrl.includes("votre-projet")) {
    return response;
  }

  // Vérification rapide : y a-t-il un cookie de session Supabase ?
  const hasSupabaseCookie = request.cookies
    .getAll()
    .some((c) => c.name.startsWith("sb-") && c.value.length > 0);

  if (!hasSupabaseCookie) {
    if (isStudentRoute || isAdminRoute) {
      const url = request.nextUrl.clone();
      url.pathname = "/connexion";
      url.searchParams.set("next", pathname);
      return NextResponse.redirect(url);
    }
    return response;
  }

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      get(name: string) {
        return request.cookies.get(name)?.value;
      },
      set(name: string, value: string, options: CookieOptions) {
        request.cookies.set({
          name,
          value,
        });
        response = NextResponse.next({
          request: {
            headers: request.headers,
          },
        });
        response.cookies.set({
          name,
          value,
          ...options,
          // Session longue de 60 jours
          maxAge: 60 * 60 * 24 * 60,
        });
      },
      remove(name: string, options: CookieOptions) {
        request.cookies.set({
          name,
          value: "",
          ...options,
        });
        response = NextResponse.next({
          request: {
            headers: request.headers,
          },
        });
        response.cookies.set({
          name,
          value: "",
          ...options,
        });
      },
    },
  });

  // Appel getUser() protégé par un timeout strict pour éviter 504 MIDDLEWARE_INVOCATION_TIMEOUT sur Vercel Edge
  const authResult = await withTimeout(
    supabase.auth.getUser().catch(() => null),
    AUTH_TIMEOUT_MS
  );

  // Si Supabase met trop de temps à répondre en Edge, laisser la page serveur gérer l'auth (pas de 504)
  if (!authResult) {
    return response;
  }

  const user = authResult.data?.user ?? null;

  // 1. Redirection des utilisateurs déjà connectés accédant à /connexion ou /inscription
  if (user && isAuthPage) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    return NextResponse.redirect(url);
  }

  // 2. Protection des routes élèves (/compte, /dashboard, /abonnement, /cours, /notifications)
  if (!user && isStudentRoute) {
    const url = request.nextUrl.clone();
    url.pathname = "/connexion";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  // 3. Protection stricte des routes administratives (/admin/*)
  if (isAdminRoute) {
    if (!user) {
      const url = request.nextUrl.clone();
      url.pathname = "/connexion";
      url.searchParams.set("next", pathname);
      return NextResponse.redirect(url);
    }

    // Vérification du rôle dans la table profiles avec timeout de sécurité
    const profileResult = await withTimeout(
      Promise.resolve(
        supabase
          .from("profiles")
          .select("role, is_banned")
          .eq("id", user.id)
          .single()
      ).catch(() => null),
      AUTH_TIMEOUT_MS
    );

    if (profileResult) {
      const profile = profileResult.data;
      if (!profile || profile.role !== "admin" || profile.is_banned) {
        const url = request.nextUrl.clone();
        url.pathname = "/dashboard";
        return NextResponse.redirect(url);
      }
    }
  }

  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|assets|icons|manifest\\.json|manifest\\.webmanifest|sw\\.js|robots\\.txt|sitemap\\.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$).*)",
  ],
};
