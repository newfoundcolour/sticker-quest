"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Container } from "@/components/Container";
import { StickerTypeImage } from "@/components/StickerTypeImage";
import {
  STICKER_TYPE_DESCRIPTIONS,
  STICKER_TYPE_GROUPS,
  STICKER_TYPE_LABELS,
  STICKER_TYPE_SLUGS,
} from "@/lib/stickerTypeSlug";
import type { StickerType } from "@/generated/prisma/client";
import type { NavAccount } from "@/lib/navAccount";
import { AccountNav } from "@/components/nav/AccountNav";

export function NavBar({ cartCount, account }: { cartCount: number; account: NavAccount | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const showMenu = open || hovered;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Tap or click outside closes the menu. Needed on touch screens: iOS doesn't focus
  // buttons on tap, so the blur handler below never fires there.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function closeMenu() {
    setOpen(false);
    setHovered(false);
  }

  function goToType(type: StickerType) {
    closeMenu();
    triggerRef.current?.blur();
    router.push(`/configure/${STICKER_TYPE_SLUGS[type]}`);
  }

  return (
    <header className="relative z-10 bg-night">
      <Container className="flex flex-wrap items-center gap-3 py-3 sm:flex-nowrap sm:gap-5 sm:py-3.5">
        <Link href="/" className="shrink-0" aria-label="Sticker Quest home">
          <Image
            src="/brand/logo-sticker-quest.png"
            alt=""
            width={98}
            height={58}
            priority
            className="h-9 w-auto transition-transform duration-200 hover:scale-105 sm:h-12 md:h-[58px]"
          />
        </Link>

        {/* Phones: pushes the account and cart buttons right; the search drops to its own row below. */}
        <div aria-hidden className="flex-1 sm:hidden" />

        <div
          ref={menuRef}
          className="relative order-last min-w-0 basis-full sm:order-none sm:basis-auto sm:flex-1"
          // Hover-to-open is for mice only: on touch screens a tap also fires mouseenter,
          // which would keep the menu open when the pill is tapped again to close it.
          onPointerEnter={(e) => {
            if (e.pointerType === "mouse") setHovered(true);
          }}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse") setHovered(false);
          }}
          // Close once focus leaves the whole dropdown, so keyboard users can tab into the options.
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") closeMenu();
          }}
        >
          <button
            ref={triggerRef}
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={showMenu}
            aria-haspopup="true"
            className="flex h-11 w-full items-center gap-2 rounded-full border-2 border-white/[0.19] bg-white/[0.08] px-3.5 text-left outline-none! sm:h-[46px] sm:gap-3 sm:px-[22px]"
          >
            <span aria-hidden className="text-base font-black text-zap">
              ✦
            </span>
            <span className="min-w-0 flex-1 truncate text-base font-bold text-white">
              Select sticker type...
            </span>
            <svg
              aria-hidden
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
              className={[
                "size-5 shrink-0 text-white/70 transition-transform duration-150",
                showMenu ? "rotate-180" : "",
              ].join(" ")}
            >
              <path d="M6 9l6 6 6-6" />
            </svg>
          </button>

          {showMenu && (
            // pt-2 (not mt-2) so the gap below the pill still counts as hovering the menu.
            <div className="absolute left-0 right-0 top-full z-10 pt-2">
              <div className="relative isolate max-h-[min(70vh,560px)] overflow-y-auto overscroll-contain rounded-[20px] border-[1.5px] border-grape bg-night shadow-card sm:max-h-none sm:overflow-hidden">
                {/* Same grape glows as the page background, fading up from the bottom corners. */}
                <div aria-hidden className="page-glow-left absolute bottom-0 left-0 -z-10 h-[85%] w-[70%]" />
                <div aria-hidden className="page-glow-right absolute bottom-0 right-0 -z-10 h-[85%] w-[70%]" />
                <div className="grid gap-1 p-2 sm:grid-cols-2">
                  {STICKER_TYPE_GROUPS.map((group) => (
                    <div key={group.title}>
                      <p className="px-2 py-1 text-xs font-black uppercase tracking-wide text-zap">
                        {group.title}
                      </p>
                      <div className="flex flex-col">
                        {group.types.map((type) => (
                          <button
                            key={type}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => goToType(type)}
                            className="flex items-start gap-2 rounded-xl p-2 text-left transition-colors hover:bg-zap/20"
                          >
                            <StickerTypeImage type={type} className="h-8 w-8 shrink-0 text-white" />
                            <span>
                              <span className="block text-sm font-black text-white">
                                {STICKER_TYPE_LABELS[type]}
                              </span>
                              <span className="line-clamp-2 block text-xs text-white/60">
                                {STICKER_TYPE_DESCRIPTIONS[type]}
                              </span>
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        <AccountNav account={account} />

        <Link
          href="/cart"
          className="relative flex size-11 shrink-0 flex-col items-center justify-center"
          aria-label={`Cart${cartCount > 0 ? `, ${cartCount} item${cartCount === 1 ? "" : "s"}` : ""}`}
        >
          <Image src="/icons/cart.svg" alt="" width={23} height={23} />
          <span className="absolute left-7 top-0 flex size-[17px] items-center justify-center rounded-full bg-blaze text-[10px] font-black text-white">
            {cartCount}
          </span>
        </Link>
      </Container>
    </header>
  );
}
