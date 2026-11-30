package mage.abilities.keyword;

import mage.abilities.costs.common.ReturnToHandChosenControlledPermanentCost;
import mage.abilities.costs.mana.ManaCostsImpl;
import mage.cards.Card;
import mage.constants.SpellAbilityCastMode;
import mage.filter.common.FilterControlledCreaturePermanent;
import mage.filter.predicate.Predicates;
import mage.filter.predicate.mageobject.AbilityPredicate;
import mage.target.common.TargetControlledPermanent;

/**
 * Cast from the graveyard for the listed mana cost and return a creature you
 * control to its owner's hand. Exile the spell when it leaves the stack.
 *
 * @author muz
 */
public class BeamMeUpAbility extends CastFromGraveyardAbility {

    public BeamMeUpAbility(Card card, String manaString) {
        this(card, manaString, new FilterControlledCreaturePermanent());
    }

    /**
     * @param filter the creatures that may be returned to pay the cost; a permanent that can't be beamed up
     *               ({@link CantBeBeamedUpAbility}) is always excluded
     */
    public BeamMeUpAbility(Card card, String manaString, FilterControlledCreaturePermanent filter) {
        super(card, new ManaCostsImpl<>(manaString), SpellAbilityCastMode.BEAM_ME_UP);
        FilterControlledCreaturePermanent beamable = filter.copy();
        beamable.add(Predicates.not(new AbilityPredicate(CantBeBeamedUpAbility.class)));
        this.addCost(new ReturnToHandChosenControlledPermanentCost(new TargetControlledPermanent(1, 1, beamable, true)));
    }

    private BeamMeUpAbility(final BeamMeUpAbility ability) {
        super(ability);
    }

    @Override
    public BeamMeUpAbility copy() {
        return new BeamMeUpAbility(this);
    }

    @Override
    public String getRule() {
        return name + " <i>(You may cast this card from your graveyard for " + getManaCosts().getText()
            + " if you also return a creature you control to its owner's hand. Then exile this spell.)</i>";
    }
}
