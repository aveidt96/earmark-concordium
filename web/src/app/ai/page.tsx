import type { Metadata } from "next";
import { PublicPayPalAiPage } from "../../components/public-paypal-pages";

export const metadata: Metadata = {
  title: "Earmark AI",
};

export default function EarmarkAiPage() {
  return <PublicPayPalAiPage />;
}
