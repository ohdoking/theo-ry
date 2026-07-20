"""
Theo-ry AI Service Module

Provides two core functions:
1. analyze_backlog_pattern() - Analyzes raw tenant logs to identify recurring issues
2. route_conversation() - Routes live tenant messages to active skills

Supports both mock and real AI implementations via environment variable.
"""

import os
import json
import logging
from typing import List, Dict, Optional
from datetime import datetime

logger = logging.getLogger("theo-ry.ai")

# Configuration
USE_MOCK_AI = os.getenv("USE_MOCK_AI", "true").lower() == "true"
PLATFORM_FEE_PERCENT = 20
CONTRACTOR_PAYOUT_PERCENT = 80
SUPPORTED_TYPES = ["plumber", "electrician", "heater_expert"]


# ============================================================================
# MOCK IMPLEMENTATIONS
# ============================================================================

def mock_analyze_backlog_pattern(raw_logs: List[str]) -> Dict:
    """
    Mock implementation of backlog pattern analysis.
    
    When given >=3 raw tenant logs, identifies the most critical recurring
    property operational anomaly and returns a skill definition.
    
    Args:
        raw_logs: List of raw tenant text logs
        
    Returns:
        JSON object with skill_id, skill_name, description, issue_type,
        quote_amount, quote_description, response_script
    """
    if len(raw_logs) < 3:
        raise ValueError("Need at least 3 raw logs for pattern analysis")
    
    # Mock pattern detection - simulates AI analysis
    # In real implementation, this would use LLM to cluster and identify patterns
    
    # Check for common patterns in the logs
    all_text = " ".join(raw_logs).lower()
    
    # Mock pattern matching for demonstration
    if "f.22" in all_text or "pressure" in all_text or "boiler" in all_text:
        return {
            "skill_id": "vaillant_boiler_f22",
            "skill_name": "Vaillant Boiler F.22 Pressure Re-balancer",
            "description": "Automated diagnosis and resolution for Vaillant boiler F.22 low water pressure faults. Detects pressure drops below 1.0 bar and guides tenants through filling valve procedure or dispatches technician.",
            "issue_type": "heater_expert",
            "quote_amount": 89,
            "quote_description": "Emergency boiler pressure re-balancing service with diagnostic call-out",
            "response_script": "Diagnostic locked: Vaillant Boiler Low Pressure Fault. System bypass initiated. Please check the pressure gauge on your boiler. Is the needle below 1.0 bar? If yes, locate the filling valve underneath (usually a blue or black knob). Turn it counter-clockwise slowly until the gauge reaches 1.5 bar, then close firmly. If the error persists after 10 minutes, I will dispatch a certified heating specialist."
        }
    elif "leak" in all_text or "water" in all_text or "pipe" in all_text:
        return {
            "skill_id": "water_leak_detection",
            "skill_name": "Water Leak Emergency Response",
            "description": "Rapid response system for water leak detection and containment. Identifies leak sources, provides immediate containment instructions, and dispatches emergency plumbing services.",
            "issue_type": "plumber",
            "quote_amount": 99,
            "quote_description": "Emergency water leak assessment and containment service",
            "response_script": "Water leak detected. Please locate your main water shut-off valve (typically near the water meter or where the main line enters your property). Turn it clockwise to stop water flow. If you cannot locate it or the leak is severe, I will dispatch an emergency plumber immediately. Please confirm: is the leak affecting electrical outlets or appliances?"
        }
    elif "power" in all_text or "electric" in all_text or "outlet" in all_text:
        return {
            "skill_id": "electrical_outage_diagnostic",
            "skill_name": "Electrical Outage Diagnostic System",
            "description": "Automated electrical fault detection and triage. Distinguishes between localized outlet failures, circuit breaker trips, and building-wide outages. Provides safety guidance and dispatches certified electricians.",
            "issue_type": "electrician",
            "quote_amount": 109,
            "quote_description": "Electrical fault diagnostic and emergency repair service",
            "response_script": "Electrical issue detected. First, check your circuit breaker panel - have any tripped (switch in middle or OFF position)? If yes, try resetting once. If it trips again immediately, do not reset again - this indicates a fault. Please confirm: is this affecting a single outlet, a room, or the entire apartment?"
        }
    else:
        # Default fallback pattern
        return {
            "skill_id": "general_maintenance_triage",
            "skill_name": "General Maintenance Triage System",
            "description": "General purpose maintenance issue triage for uncategorized property operational issues. Routes to appropriate specialist based on issue characteristics.",
            "issue_type": "plumber",  # Default to plumber as most common
            "quote_amount": 79,
            "quote_description": "General maintenance assessment and specialist dispatch",
            "response_script": "I've logged your maintenance request. To help me identify the right specialist, could you provide more details? Is this related to: water/plumbing, heating/cooling, electrical systems, doors/locks, or something else? I'll dispatch the appropriate specialist based on your response."
        }


def mock_route_conversation(tenant_message: str, active_skills: List[Dict]) -> str:
    """
    Mock implementation of live conversation routing.
    
    Compares the inbound tenant message against the list of ACTIVE skills.
    Returns the skill_id if it matches an active skill, or "UNKNOWN" if no match.
    
    Args:
        tenant_message: The live tenant message
        active_skills: List of active skill dictionaries with skill_id and keywords
        
    Returns:
        skill_id if matched, or "UNKNOWN"
    """
    message_lower = tenant_message.lower()
    
    # Mock skill matching based on keywords
    # In real implementation, this would use LLM semantic matching
    
    # Check for boiler/heating issues
    if any(keyword in message_lower for keyword in ["boiler", "heating", "f.22", "f22", "pressure", "radiator", "cold"]):
        # Look for matching active skill
        for skill in active_skills:
            if "boiler" in skill.get("skill_id", "").lower() or "heater" in skill.get("skill_id", "").lower():
                return skill["skill_id"]
        return "vaillant_boiler_f22"  # Default match for demo
    
    # Check for water/plumbing issues
    elif any(keyword in message_lower for keyword in ["leak", "water", "pipe", "drain", "toilet", "sink", "faucet"]):
        for skill in active_skills:
            if "leak" in skill.get("skill_id", "").lower() or "water" in skill.get("skill_id", "").lower():
                return skill["skill_id"]
        return "water_leak_detection"  # Default match for demo
    
    # Check for electrical issues
    elif any(keyword in message_lower for keyword in ["power", "electric", "outlet", "light", "breaker", "spark"]):
        for skill in active_skills:
            if "electric" in skill.get("skill_id", "").lower():
                return skill["skill_id"]
        return "electrical_outage_diagnostic"  # Default match for demo
    
    # No match found
    return "UNKNOWN"


# ============================================================================
# REAL AI IMPLEMENTATIONS (to be implemented with actual LLM)
# ============================================================================

async def real_analyze_backlog_pattern(raw_logs: List[str]) -> Dict:
    """
    Real implementation using LLM for backlog pattern analysis.
    
    This function would call Ollama or another LLM to:
    1. Cluster the raw logs by similarity
    2. Identify the most common/recurring pattern
    3. Generate a skill definition with all required fields
    
    Args:
        raw_logs: List of raw tenant text logs
        
    Returns:
        JSON object with skill definition
    """
    # TODO: Implement with actual LLM call
    # This would use the existing ollama_chat function from main.py
    raise NotImplementedError("Real AI implementation not yet deployed")


async def real_route_conversation(tenant_message: str, active_skills: List[Dict]) -> str:
    """
    Real implementation using LLM for conversation routing.
    
    This function would call Ollama or another LLM to:
    1. Compare the tenant message against active skill descriptions
    2. Use semantic similarity to find the best match
    3. Return the skill_id or "UNKNOWN"
    
    Args:
        tenant_message: The live tenant message
        active_skills: List of active skill dictionaries
        
    Returns:
        skill_id if matched, or "UNKNOWN"
    """
    # TODO: Implement with actual LLM call
    # This would use the existing ollama_chat function from main.py
    raise NotImplementedError("Real AI implementation not yet deployed")


# ============================================================================
# PUBLIC INTERFACE (routes to mock or real based on config)
# ============================================================================

async def analyze_backlog_pattern(raw_logs: List[str]) -> Dict:
    """
    Analyze raw tenant logs to identify recurring property operational anomalies.
    
    This is the main entry point for TASK 1: BACKLOG PATTERN ANALYSIS.
    
    Args:
        raw_logs: List of raw tenant text logs (minimum 3 required)
        
    Returns:
        JSON object with keys:
        - skill_id: Unique lowercase snake_case ID
        - skill_name: Professional engineering title
        - description: Technical summary of what this automation fixes
        - issue_type: One of "plumber", "electrician", "heater_expert"
        - quote_amount: Integer cost in Euros (60-150)
        - quote_description: Dispatch line item for the invoice
        - response_script: Premium step-by-step diagnostic text
        
    Raises:
        ValueError: If fewer than 3 logs provided
    """
    logger.info(f"Analyzing backlog pattern with {len(raw_logs)} logs (mock={USE_MOCK_AI})")
    
    if USE_MOCK_AI:
        return mock_analyze_backlog_pattern(raw_logs)
    else:
        return await real_analyze_backlog_pattern(raw_logs)


async def route_conversation(tenant_message: str, active_skills: List[Dict]) -> str:
    """
    Route live tenant message to matching active skill.
    
    This is the main entry point for TASK 2: LIVE CONVERSATION ROUTING.
    
    Args:
        tenant_message: The inbound tenant message
        active_skills: List of active skill dictionaries from database
        
    Returns:
        skill_id if matches an active skill, or "UNKNOWN"
    """
    logger.info(f"Routing conversation message (mock={USE_MOCK_AI}): {tenant_message[:50]}...")
    
    if USE_MOCK_AI:
        return mock_route_conversation(tenant_message, active_skills)
    else:
        return await real_route_conversation(tenant_message, active_skills)


# ============================================================================
# UTILITY FUNCTIONS
# ============================================================================

def validate_skill_definition(skill: Dict) -> bool:
    """
    Validate that a skill definition meets all requirements.
    
    Args:
        skill: Dictionary containing skill definition
        
    Returns:
        True if valid, raises ValueError if invalid
    """
    required_keys = [
        "skill_id", "skill_name", "description", "issue_type",
        "quote_amount", "quote_description", "response_script"
    ]
    
    for key in required_keys:
        if key not in skill:
            raise ValueError(f"Missing required key: {key}")
    
    if skill["issue_type"] not in SUPPORTED_TYPES:
        raise ValueError(f"Invalid issue_type: {skill['issue_type']}. Must be one of {SUPPORTED_TYPES}")
    
    if not isinstance(skill["quote_amount"], int) or skill["quote_amount"] < 60 or skill["quote_amount"] > 150:
        raise ValueError("quote_amount must be an integer between 60 and 150")
    
    if not isinstance(skill["skill_id"], str) or not skill["skill_id"].islower() or "_" not in skill["skill_id"]:
        raise ValueError("skill_id must be lowercase snake_case")
    
    return True


def calculate_payouts(quote_amount: int) -> Dict[str, float]:
    """
    Calculate platform fee and contractor payout based on quote amount.
    
    Args:
        quote_amount: Total quote amount in Euros
        
    Returns:
        Dictionary with platform_fee_eur and contractor_payout_eur
    """
    platform_fee = quote_amount * (PLATFORM_FEE_PERCENT / 100)
    contractor_payout = quote_amount * (CONTRACTOR_PAYOUT_PERCENT / 100)
    
    return {
        "platform_fee_eur": round(platform_fee, 2),
        "contractor_payout_eur": round(contractor_payout, 2),
        "platform_fee_percent": PLATFORM_FEE_PERCENT,
        "contractor_payout_percent": CONTRACTOR_PAYOUT_PERCENT
    }
