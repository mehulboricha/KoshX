from app.api.action_center import router as action_center_router
from app.api.admin_users import router as admin_users_router
from app.api.auth import router as auth_router
from app.api.cas import router as cas_router
from app.api.core import router as core_router
from app.api.credit_cards import router as credit_cards_router
from app.api.gold import router as gold_router
from app.api.health import router as health_router
from app.api.insurance import router as insurance_router
from app.api.mf_research import router as mf_research_router
from app.api.mutual_funds import router as mutual_funds_router
from app.api.portfolio import router as portfolio_router
from app.api.sync import router as sync_router
from app.api.system import router as system_router
from app.api.tax import router as tax_router
from app.api.vehicles import router as vehicles_router
from app.api.wealth import router as wealth_router

__all__ = [
    "action_center_router",
    "admin_users_router",
    "auth_router",
    "cas_router",
    "core_router",
    "credit_cards_router",
    "gold_router",
    "health_router",
    "insurance_router",
    "mf_research_router",
    "mutual_funds_router",
    "portfolio_router",
    "sync_router",
    "system_router",
    "tax_router",
    "vehicles_router",
    "wealth_router",
]
