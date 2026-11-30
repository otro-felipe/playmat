package mage.cards.b;

import mage.MageInt;
import mage.abilities.Ability;
import mage.abilities.common.CardsLeaveGraveyardTriggeredAbility;
import mage.abilities.common.EntersBattlefieldTriggeredAbility;
import mage.abilities.effects.OneShotEffect;
import mage.abilities.effects.common.GainLifeEffect;
import mage.abilities.effects.common.LoseLifeOpponentsEffect;
import mage.abilities.effects.common.SacrificeTargetEffect;
import mage.abilities.common.delayed.AtTheBeginOfNextEndStepDelayedTriggeredAbility;
import mage.abilities.effects.common.continuous.GainAbilityTargetEffect;
import mage.abilities.keyword.FlyingAbility;
import mage.abilities.keyword.HasteAbility;
import mage.cards.Card;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.ComparisonType;
import mage.constants.Duration;
import mage.constants.Outcome;
import mage.constants.SubType;
import mage.constants.Zone;
import mage.filter.FilterCard;
import mage.filter.common.FilterCreatureCard;
import mage.filter.predicate.mageobject.ManaValuePredicate;
import mage.game.Game;
import mage.game.permanent.Permanent;
import mage.game.permanent.token.Token;
import mage.players.Player;
import mage.target.common.TargetCardInYourGraveyard;
import mage.target.targetpointer.FixedTargets;
import mage.util.functions.CopyTokenFunction;

import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * @author Thoughtseize
 */
public final class Blastoneuron extends CardImpl {

    private static final FilterCard filter = new FilterCreatureCard("creature card with mana value 3 or less from your graveyard");

    static {
        filter.add(new ManaValuePredicate(ComparisonType.OR_LESS, 3));
    }

    public Blastoneuron(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.CREATURE}, "{3}{B}");

        this.subtype.add(SubType.JELLYFISH);
        this.subtype.add(SubType.LEECH);
        this.power = new MageInt(2);
        this.toughness = new MageInt(2);

        // Flying
        this.addAbility(FlyingAbility.getInstance());

        // When this creature enters, exile target creature card with mana value 3 or less from your graveyard. Create a token that's a copy of it. That token gains haste. Sacrifice it at the beginning of the next end step.
        Ability ability = new EntersBattlefieldTriggeredAbility(new BlastoneuronEffect());
        ability.addTarget(new TargetCardInYourGraveyard(filter));
        this.addAbility(ability);

        // Whenever one or more cards leave your graveyard, each opponent loses 1 life and you gain 1 life.
        Ability drain = new CardsLeaveGraveyardTriggeredAbility(new LoseLifeOpponentsEffect(1));
        drain.addEffect(new GainLifeEffect(1).concatBy("and"));
        this.addAbility(drain);
    }

    private Blastoneuron(final Blastoneuron card) {
        super(card);
    }

    @Override
    public Blastoneuron copy() {
        return new Blastoneuron(this);
    }
}

class BlastoneuronEffect extends OneShotEffect {

    BlastoneuronEffect() {
        super(Outcome.PutCreatureInPlay);
        staticText = "exile target creature card with mana value 3 or less from your graveyard. Create a token that's "
                + "a copy of it. That token gains haste. Sacrifice it at the beginning of the next end step";
    }

    private BlastoneuronEffect(final BlastoneuronEffect effect) {
        super(effect);
    }

    @Override
    public BlastoneuronEffect copy() {
        return new BlastoneuronEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        Card card = game.getCard(getTargetPointer().getFirst(game, source));
        if (controller == null || card == null) {
            return false;
        }
        controller.moveCards(card, Zone.EXILED, source, game);
        Token token = CopyTokenFunction.createTokenCopy(card, game);
        token.putOntoBattlefield(1, game, source, controller.getId());
        List<Permanent> created = token.getLastAddedTokenIds().stream()
                .map(game::getPermanent)
                .filter(Objects::nonNull)
                .collect(Collectors.toList());
        if (created.isEmpty()) {
            return true;
        }
        game.addEffect(new GainAbilityTargetEffect(HasteAbility.getInstance(), Duration.Custom)
                .setTargetPointer(new FixedTargets(created, game)), source);
        game.addDelayedTriggeredAbility(new AtTheBeginOfNextEndStepDelayedTriggeredAbility(
                new SacrificeTargetEffect("sacrifice it").setTargetPointer(new FixedTargets(created, game))
        ), source);
        return true;
    }
}
