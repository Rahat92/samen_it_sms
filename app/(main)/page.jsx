export const dynamic = "force-dynamic";
import DashboardView from "@/components/views/DashboardView";
import { getCurrentUser } from "@/lib/auth";

export const metadata = { title: { absolute: "Dashboard · Mail Dashboard" } };

export default async function Page() {
  const currentUser = await getCurrentUser()
  return <DashboardView currentUser = {currentUser} />;
}
