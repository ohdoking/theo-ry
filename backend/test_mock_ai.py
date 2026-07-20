"""
Test script for Theo-ry Mock AI Service

Tests the mock implementations of:
1. analyze_backlog_pattern() - TASK 1: Backlog Pattern Analysis
2. route_conversation() - TASK 2: Live Conversation Routing

Based on the provided mock conversation flow.
"""

import asyncio
import sys
import os

# Add the backend directory to the path
sys.path.insert(0, os.path.dirname(__file__))

from ai_service import (
    analyze_backlog_pattern,
    route_conversation,
    validate_skill_definition,
    calculate_payouts
)


async def test_analyze_backlog_pattern():
    """Test TASK 1: Backlog Pattern Analysis with >=3 raw logs"""
    print("=" * 60)
    print("TEST 1: Backlog Pattern Analysis")
    print("=" * 60)
    
    # Simulate raw tenant logs about boiler issues
    raw_logs = [
        "My heating unit is completely dead. The control panel is blinking an error code and the apartment is freezing.",
        "It says F.22, and the needle is sitting all the way down at zero.",
        "Boiler showing F.22 error, pressure gauge at zero, no heating.",
        "Control panel flashing F.22, apartment is cold, pressure needle at bottom."
    ]
    
    print(f"\nInput: {len(raw_logs)} raw tenant logs")
    for i, log in enumerate(raw_logs, 1):
        print(f"  {i}. {log}")
    
    try:
        result = await analyze_backlog_pattern(raw_logs)
        print("\n✅ Analysis Result:")
        print(f"  skill_id: {result['skill_id']}")
        print(f"  skill_name: {result['skill_name']}")
        print(f"  description: {result['description']}")
        print(f"  issue_type: {result['issue_type']}")
        print(f"  quote_amount: €{result['quote_amount']}")
        print(f"  quote_description: {result['quote_description']}")
        print(f"  response_script: {result['response_script']}")
        
        # Validate the result
        validate_skill_definition(result)
        print("\n✅ Skill definition is valid")
        
        # Test payout calculation
        payouts = calculate_payouts(result['quote_amount'])
        print(f"\n💰 Payout Breakdown (€{result['quote_amount']}):")
        print(f"  Platform Fee (20%): €{payouts['platform_fee_eur']}")
        print(f"  Contractor Payout (80%): €{payouts['contractor_payout_eur']}")
        
        return True
    except Exception as e:
        print(f"\n❌ Test failed: {e}")
        return False


async def test_route_conversation():
    """Test TASK 2: Live Conversation Routing"""
    print("\n" + "=" * 60)
    print("TEST 2: Live Conversation Routing")
    print("=" * 60)
    
    # Simulate active skills from database
    active_skills = [
        {
            "skill_id": "vaillant_boiler_f22",
            "skill_name": "Vaillant Boiler F.22 Pressure Re-balancer",
            "description": "Automated diagnosis and resolution for Vaillant boiler F.22 low water pressure faults."
        },
        {
            "skill_id": "water_leak_detection",
            "skill_name": "Water Leak Emergency Response",
            "description": "Rapid response system for water leak detection and containment."
        }
    ]
    
    print(f"\nActive Skills: {len(active_skills)}")
    for skill in active_skills:
        print(f"  - {skill['skill_id']}: {skill['skill_name']}")
    
    # Test messages from the mock conversation
    test_messages = [
        "Hey, my heating unit is completely dead. The control panel is blinking an error code and the apartment is freezing.",
        "It says F.22, and the needle is sitting all the way down at zero.",
        "There's a water leak in my kitchen sink.",
        "My power went out in the living room.",
        "I need help with my door lock."
    ]
    
    print("\nTesting message routing:")
    all_passed = True
    
    for message in test_messages:
        try:
            result = await route_conversation(message, active_skills)
            status = "✅" if result != "UNKNOWN" else "⚠️"
            print(f"{status} Message: '{message[:50]}...'")
            print(f"   Result: {result}")
        except Exception as e:
            print(f"❌ Message: '{message[:50]}...'")
            print(f"   Error: {e}")
            all_passed = False
    
    return all_passed


async def test_insufficient_logs():
    """Test that analyze_backlog_pattern requires >=3 logs"""
    print("\n" + "=" * 60)
    print("TEST 3: Insufficient Logs Validation")
    print("=" * 60)
    
    raw_logs = [
        "My boiler is broken.",
        "It shows an error code."
    ]
    
    print(f"\nInput: {len(raw_logs)} raw tenant logs (should fail)")
    
    try:
        result = await analyze_backlog_pattern(raw_logs)
        print(f"❌ Test failed: Should have raised ValueError but got result: {result}")
        return False
    except ValueError as e:
        print(f"✅ Correctly raised ValueError: {e}")
        return True
    except Exception as e:
        print(f"❌ Unexpected error: {e}")
        return False


async def main():
    """Run all tests"""
    print("\n🤖 Theo-ry Mock AI Service Test Suite")
    print("=" * 60)
    
    # Set mock mode for testing
    os.environ["USE_MOCK_AI"] = "true"
    
    results = []
    
    # Run tests
    results.append(("Backlog Pattern Analysis", await test_analyze_backlog_pattern()))
    results.append(("Live Conversation Routing", await test_route_conversation()))
    results.append(("Insufficient Logs Validation", await test_insufficient_logs()))
    
    # Summary
    print("\n" + "=" * 60)
    print("TEST SUMMARY")
    print("=" * 60)
    
    passed = sum(1 for _, result in results if result)
    total = len(results)
    
    for test_name, result in results:
        status = "✅ PASSED" if result else "❌ FAILED"
        print(f"{status}: {test_name}")
    
    print(f"\nTotal: {passed}/{total} tests passed")
    
    if passed == total:
        print("\n🎉 All tests passed! Mock AI service is working correctly.")
        return 0
    else:
        print(f"\n⚠️ {total - passed} test(s) failed.")
        return 1


if __name__ == "__main__":
    exit_code = asyncio.run(main())
    sys.exit(exit_code)
